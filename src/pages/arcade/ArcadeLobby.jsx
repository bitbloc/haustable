/**
 * ArcadeLobby.jsx
 * The arcade's front page: pick a game, see today's rewards, the month's top ten and the lo-fi room.
 * It also owns the member session and saves scores for both games.
 */
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import confetti from 'canvas-confetti';
import { toast } from 'sonner';
import { supabase } from '../../lib/supabaseClient';
import { getAppOrigin } from '../../utils/urlHelper';
import { resolveTableIdentifier } from '../../utils/tableResolver';
import ArcadePreview from './ArcadePreview';
import ClaimSheet, { RankBadge } from './ClaimSheet';
import { useLofi, LofiMiniPlayer, LofiStudio } from './lofi/LofiLounge';
import { ArcadeButton, GameLoading } from './game/ui/ArcadeScreens';
import { REWARD_STEPS, WEEKLY_COIN_CAP } from './game/utils/arcadeRewards';
import { pixelSound, normalizeLeaderboard, syncMonthlyArcadeStorage } from './game/utils/pixelSoundEngine';

// Each game loads when it is picked, so opening the lobby never downloads a game engine
const loadTaiPla = () => import('./game/TaiPlaMiniGame');
const loadFlappy = () => import('./FlappyCatGame');

const GAMES = [
  {
    id: 'tai_pla',
    title: 'TAI-PLA RUN',
    tagline: 'วิ่งเก็บวัตถุดิบริมโขง',
    bestKey: 'tai_pla_high_score',
    load: loadTaiPla,
    Game: lazy(loadTaiPla)
  },
  {
    id: 'flappy',
    title: 'FLAPPY CAT',
    tagline: 'บินลอดฝักสะตอ',
    bestKey: 'flappy_high_score',
    load: loadFlappy,
    Game: lazy(loadFlappy)
  }
];

const NO_STATS = { weeklyTotal: 0, todayPipe20: false, todayPipe35: false, todayRaffle40: false };
const CARD = 'rounded-3xl border-2 border-[var(--charcoal)] bg-[var(--cream)]';

function readBests() {
  syncMonthlyArcadeStorage();
  return Object.fromEntries(GAMES.map((g) => [g.id, parseInt(localStorage.getItem(g.bestKey) || '0', 10) || 0]));
}

function rewardMessage(data) {
  const parts = [];
  if (Number(data?.coins_awarded) > 0) parts.push(`${Number(data.coins_awarded)} XH`);
  if (data?.raffle_awarded) parts.push('ตั๋วสุ่มรางวัล 1 ใบ');
  if (parts.length) return `ได้รับ ${parts.join(' และ ')} แล้ว`;
  if (Number(data?.weekly_total) >= WEEKLY_COIN_CAP) return `สัปดาห์นี้รับครบ ${WEEKLY_COIN_CAP} XH แล้ว คะแนนขึ้นอันดับตามปกติ`;
  return 'คะแนนอยู่ในอันดับของเดือนนี้แล้ว';
}

export default function ArcadeLobby() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryTableId = searchParams.get('tableId');
  const [activeTableId, setActiveTableId] = useState(null);
  const [activeTableName, setActiveTableName] = useState('');

  const [leaderboard, setLeaderboard] = useState([]);
  const queryTab = searchParams.get('tab');
  const queryGame = searchParams.get('game');
  const activeGame =
    queryGame === 'tai_pla' || queryTab === 'tai_pla' || queryTab === 'sator_chill'
      ? GAMES[0]
      : queryGame === 'flappy' || queryTab === 'game'
        ? GAMES[1]
        : null;
  const openedHereRef = useRef(false);
  const [showStudioModal, setShowStudioModal] = useState(() => queryTab === 'lofi' || queryTab === 'chill');
  const [bests, setBests] = useState(readBests);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Authentication & Claiming states
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [userStats, setUserStats] = useState(NO_STATS);

  const [showClaimModal, setShowClaimModal] = useState(false);
  const [claimScore, setClaimScore] = useState(0);
  const [claimStatus, setClaimStatus] = useState('idle'); // 'idle' | 'saving' | 'success' | 'error'
  const [claimError, setClaimError] = useState('');
  const [lineBusy, setLineBusy] = useState(false);
  const onSavedRef = useRef(null); // tells the game its score really was saved
  const [claimResultMessage, setClaimResultMessage] = useState('');

  // Guest leaderboard submission
  const [guestName, setGuestName] = useState('');
  const [isSubmittingGuest, setIsSubmittingGuest] = useState(false);

  const lofi = useLofi();

  // Fetch session on load
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setSession(session);
    });

    return () => subscription.unsubscribe();
  }, []);

  // Restore pending claim score if they had to log in via LINE
  useEffect(() => {
    if (session) {
      const pendingScore = localStorage.getItem('pending_claim_score');
      const pendingTs = localStorage.getItem('pending_claim_ts');
      if (pendingScore && pendingTs) {
        const elapsed = Date.now() - parseInt(pendingTs);
        if (elapsed < 300000) { // 5 minutes validity
          setClaimScore(parseInt(pendingScore));
          setShowClaimModal(true);
          setClaimStatus('idle');
        }
        localStorage.removeItem('pending_claim_score');
        localStorage.removeItem('pending_claim_ts');
      }
    }
  }, [session]);

  // Fetch real-time top scores from Supabase leaderboard (deduplicated per player & auto-reset monthly)
  const fetchLeaderboard = async (isManual = false) => {
    try {
      if (isManual) {
        setIsRefreshing(true);
        pixelSound.play('ui_click');
      } else if (leaderboard.length === 0) {
        setLoading(true);
      }

      const { monthStartISO } = syncMonthlyArcadeStorage();

      const { data, error } = await supabase
        .from('leaderboard')
        .select(`
          id,
          profile_id,
          score,
          created_at,
          display_name,
          profiles (
            display_name,
            nickname
          )
        `)
        .gte('created_at', monthStartISO)
        .order('score', { ascending: false })
        .limit(40);

      if (error) throw error;

      const formatted = (data || []).map(entry => ({
        id: entry.id,
        profile_id: entry.profile_id || null,
        score: entry.score,
        display_name: entry.display_name || entry.profiles?.nickname || entry.profiles?.display_name || 'GUEST',
        created_at: entry.created_at
      }));

      let localScores = [];
      try {
        localScores = JSON.parse(localStorage.getItem('local_guest_leaderboard') || '[]');
      } catch (err) {
        console.warn('Error reading local guest leaderboard:', err);
      }

      const normalizedTop10 = normalizeLeaderboard(formatted, localScores).slice(0, 10);
      setLeaderboard(normalizedTop10);
      if (isManual) {
        toast.success('อัปเดตอันดับแล้ว');
      }
    } catch (e) {
      console.error('Failed to fetch leaderboard:', e);
      if (isManual) toast.error('โหลดอันดับไม่ได้ ลองใหม่อีกครั้ง');
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  };

  // Fetch user profile info
  const fetchUserProfile = async (userId) => {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();
      if (!error && data) {
        setProfile(data);
      }
    } catch (err) {
      console.error('Failed to fetch user profile:', err);
    }
  };

  // Fetch user milestone status and weekly coin stats
  const fetchUserStats = async (userId) => {
    try {
      const now = new Date();
      const utcTime = now.getTime() + (now.getTimezoneOffset() * 60000);
      const bangkokNow = new Date(utcTime + (7 * 3600000));
      
      // Start of Today (Bangkok)
      const bkkToday = new Date(bangkokNow);
      bkkToday.setHours(0, 0, 0, 0);
      const utcToday = new Date(bkkToday.getTime() - (7 * 3600000));
      const todayStartISO = utcToday.toISOString();

      // Start of Week (Monday) in Bangkok
      const bkkWeek = new Date(bangkokNow);
      const day = bkkWeek.getDay();
      const diff = bkkWeek.getDate() - day + (day === 0 ? -6 : 1);
      bkkWeek.setDate(diff);
      bkkWeek.setHours(0, 0, 0, 0);
      const utcWeek = new Date(bkkWeek.getTime() - (7 * 3600000));
      const weekStartISO = utcWeek.toISOString();

      // Fetch weekly coin rewards (pipe_20, pipe_35)
      const { data: weeklyLogs, error: weeklyError } = await supabase
        .from('arcade_rewards_log')
        .select('xhaus_rewarded')
        .eq('profile_id', userId)
        .in('reward_type', ['pipe_20', 'pipe_35'])
        .gte('created_at', weekStartISO);

      // Fetch today's logs
      const { data: todayLogs, error: todayError } = await supabase
        .from('arcade_rewards_log')
        .select('reward_type')
        .eq('profile_id', userId)
        .gte('created_at', todayStartISO);

      if (!weeklyError && !todayError) {
        const weeklyTotal = (weeklyLogs || []).reduce((sum, log) => sum + parseFloat(log.xhaus_rewarded || 0), 0);
        const todayPipe20 = (todayLogs || []).some(log => log.reward_type === 'pipe_20');
        const todayPipe35 = (todayLogs || []).some(log => log.reward_type === 'pipe_35');
        const todayRaffle40 = (todayLogs || []).some(log => log.reward_type === 'raffle_40');

        setUserStats({
          weeklyTotal,
          todayPipe20,
          todayPipe35,
          todayRaffle40
        });
      }
    } catch (err) {
      console.error('Failed to fetch user stats:', err);
    }
  };

  // --- Flexible Table Resolver (Table H1 Bug Fix & Active Booking Check) ---
  useEffect(() => {
    fetchLeaderboard();

    if (searchParams.get('clearTable') === 'true') {
      localStorage.removeItem('active_customer_table_id');
      localStorage.removeItem('active_customer_table_name');
      setActiveTableId(null);
      setActiveTableName('');
      return;
    }
    
    const effectiveParam = queryTableId || localStorage.getItem('active_customer_table_id');
    const savedName = localStorage.getItem('active_customer_table_name');
    
    if (effectiveParam) {
      const cleanParam = effectiveParam.trim();
      
      const resolveTable = async () => {
        const tableData = await resolveTableIdentifier(cleanParam, supabase);

        if (tableData) {
          const display = tableData.table_name || `Table ${tableData.id}`;
          
          // If not explicitly provided in URL params, verify if there is an active booking
          if (!queryTableId) {
            try {
              const { data: activeBookings } = await supabase
                .from('bookings')
                .select('id, status')
                .eq('table_id', tableData.id)
                .in('status', ['pending', 'confirmed', 'seated', 'ready'])
                .limit(1);

              if (!activeBookings || activeBookings.length === 0) {
                localStorage.removeItem('active_customer_table_id');
                localStorage.removeItem('active_customer_table_name');
                setActiveTableId(null);
                setActiveTableName('');
                return;
              }
            } catch (e) {}
          }

          setActiveTableId(tableData.table_name || tableData.id.toString());
          setActiveTableName(display);
          localStorage.setItem('active_customer_table_id', tableData.id.toString());
          localStorage.setItem('active_customer_table_name', display);
        } else if (queryTableId) {
          setActiveTableId(cleanParam);
          if (!savedName) setActiveTableName(`Table ${cleanParam}`);
        } else {
          setActiveTableId(null);
          setActiveTableName('');
        }
      };

      resolveTable();
    } else {
      setActiveTableId(null);
      setActiveTableName('');
    }
  }, [queryTableId]);

  // Realtime subscription for automatic updates whenever leaderboard table changes
  useEffect(() => {
    const channel = supabase
      .channel('arcade-leaderboard-live-channel')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'leaderboard' }, () => {
        fetchLeaderboard(false);
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    if (session?.user) {
      fetchUserProfile(session.user.id);
      fetchUserStats(session.user.id);
    } else {
      const savedMemberStr = localStorage.getItem('customer_member_profile');
      if (savedMemberStr) {
        try {
          const savedMember = JSON.parse(savedMemberStr);
          setProfile(savedMember);
        } catch (e) {
          setProfile(null);
        }
      } else {
        setProfile(null);
      }
      setUserStats(NO_STATS);
    }
  }, [session]);

  const openGame = (id) => {
    pixelSound.play('ui_click');
    openedHereRef.current = true;
    setSearchParams((prev) => {
      prev.set('game', id);
      return prev;
    });
  };

  // Leaving a game goes back to the lobby entry it was opened from, so the phone's Back button agrees
  const closeGame = useCallback(() => {
    pixelSound.play('ui_click');
    if (openedHereRef.current) {
      openedHereRef.current = false;
      navigate(-1);
      return;
    }
    setSearchParams(
      (prev) => {
        prev.delete('game');
        prev.delete('tab');
        return prev;
      },
      { replace: true }
    );
  }, [navigate, setSearchParams]);

  const activeGameId = activeGame?.id;
  useEffect(() => {
    if (!activeGameId) setBests(readBests());
  }, [activeGameId]);

  const handleClaimScore = (score, onSaved) => {
    onSavedRef.current = onSaved || null;
    setClaimScore(score);
    setClaimError('');
    setGuestName(profile?.nickname || profile?.display_name || '');
    setShowClaimModal(true);
    if (session) saveScoreToDatabase(score);
    else setClaimStatus('idle');
  };

  const closeClaim = useCallback(() => {
    pixelSound.play('ui_click');
    setShowClaimModal(false);
  }, []);

  const handleLineLogin = async () => {
    try {
      setLineBusy(true);
      localStorage.setItem('pending_claim_score', claimScore.toString());
      localStorage.setItem('pending_claim_ts', Date.now().toString());

      // Come back to the lobby address without the game in it, as sign-in has always done
      const back = new URL(window.location.href);
      back.searchParams.delete('game');
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'line',
        options: {
          redirectTo: back.toString()
        }
      });
      if (error) throw error;
    } catch (e) {
      setLineBusy(false);
      toast.error('เปิด LINE ไม่ได้ ลองใหม่อีกครั้ง');
    }
  };

  // Submit score as Guest to Leaderboard (deduplicated by display_name)
  const handleGuestSubmit = async (e) => {
    if (e) e.preventDefault();
    const finalName = ((guestName || '').trim() || 'GUEST CAT').toUpperCase();
    setIsSubmittingGuest(true);
    pixelSound.play('tier_up');

    try {
      const { monthStartISO } = syncMonthlyArcadeStorage();
      const safeScore = Math.max(0, Math.floor(Number(claimScore) || 0));

      // Check if this guest name already exists on the leaderboard to avoid duplicate rows
      const { data: existingRows } = await supabase
        .from('leaderboard')
        .select('id, score, created_at')
        .ilike('display_name', finalName)
        .is('profile_id', null)
        .order('score', { ascending: false })
        .limit(1);

      let dbError = null;
      if (existingRows && existingRows.length > 0) {
        const bestExisting = existingRows[0];
        const isStaleMonth = !bestExisting.created_at || new Date(bestExisting.created_at) < new Date(monthStartISO);
        if (isStaleMonth || safeScore > (bestExisting.score || 0)) {
          const { error: updErr } = await supabase
            .from('leaderboard')
            .update({
              score: safeScore,
              display_name: finalName,
              created_at: new Date().toISOString()
            })
            .eq('id', bestExisting.id);
          dbError = updErr;
        }
      } else {
        const { error: insErr } = await supabase
          .from('leaderboard')
          .insert({
            display_name: finalName,
            score: safeScore,
            created_at: new Date().toISOString()
          });
        dbError = insErr;
      }

      // Always keep local fallback updated for instant UI resilience
      try {
        const localScores = JSON.parse(localStorage.getItem('local_guest_leaderboard') || '[]');
        const existingIdx = localScores.findIndex(s => (s.display_name || '').toUpperCase() === finalName);
        if (existingIdx !== -1) {
          const existingCreated = localScores[existingIdx].created_at;
          const isLocalStale = !existingCreated || new Date(existingCreated) < new Date(monthStartISO);
          if (isLocalStale || safeScore > localScores[existingIdx].score) {
            localScores[existingIdx].score = safeScore;
            localScores[existingIdx].created_at = new Date().toISOString();
          }
        } else {
          localScores.push({
            id: `guest_${Date.now()}`,
            display_name: finalName,
            score: safeScore,
            created_at: new Date().toISOString()
          });
        }
        localStorage.setItem('local_guest_leaderboard', JSON.stringify(localScores));
      } catch (storageErr) {
        console.error('Local storage guest save error:', storageErr);
      }

      if (dbError) {
        console.warn('Supabase guest upsert warning, persisted locally:', dbError);
      }

      if (dbError) {
        toast.warning('ยังส่งขึ้นอันดับไม่ได้ เก็บคะแนนไว้ในเครื่องนี้ก่อน');
      } else {
        toast.success(`บันทึก ${safeScore} แต้มของ ${finalName} แล้ว`);
        confetti({ particleCount: 90, spread: 70, origin: { y: 0.6 }, disableForReducedMotion: true });
        onSavedRef.current?.();
      }
      setShowClaimModal(false);
      fetchLeaderboard();
    } catch (err) {
      console.error('Guest submit error:', err);
      toast.error('บันทึกคะแนนไม่ได้ ลองใหม่อีกครั้ง');
    } finally {
      setIsSubmittingGuest(false);
    }
  };

  const saveScoreToDatabase = async (score) => {
    try {
      setClaimStatus('saving');
      const { monthStartISO } = syncMonthlyArcadeStorage();
      const safeScore = Math.max(0, Math.floor(Number(score) || 0));
      
      const { data: profileData, error: profileError } = await supabase
        .from('profiles')
        .select('display_name, nickname')
        .eq('id', session.user.id)
        .single();

      if (profileError) throw profileError;

      const nameToDisplay = profileData.nickname || profileData.display_name || 'MEMBER';

      // Check if there is an existing score for this user
      const { data: existingLeaderboard, error: selectError } = await supabase
        .from('leaderboard')
        .select('id, score, created_at')
        .eq('profile_id', session.user.id)
        .maybeSingle();

      if (selectError) throw selectError;

      if (existingLeaderboard) {
        const isStaleMonth = !existingLeaderboard.created_at || new Date(existingLeaderboard.created_at) < new Date(monthStartISO);
        if (isStaleMonth || safeScore > (existingLeaderboard.score || 0)) {
          const { error: updateError } = await supabase
            .from('leaderboard')
            .update({
              score: safeScore,
              display_name: nameToDisplay,
              created_at: new Date().toISOString()
            })
            .eq('id', existingLeaderboard.id);

          if (updateError) throw updateError;
        }
      } else {
        const { error: insertError } = await supabase
          .from('leaderboard')
          .insert({
            profile_id: session.user.id,
            display_name: nameToDisplay,
            score: safeScore,
            created_at: new Date().toISOString()
          });

        if (insertError) throw insertError;
      }

      // Call RPC to securely claim P2E xhaus rewards & raffle tickets based on score milestones
      try {
        const { data: rpcData, error: rpcError } = await supabase
          .rpc('claim_arcade_rewards', { p_score: safeScore });

        if (rpcError) throw rpcError;
        setClaimResultMessage(rewardMessage(rpcData));
      } catch (rpcErr) {
        console.warn('Reward claim failed:', rpcErr);
        setClaimResultMessage('คะแนนขึ้นอันดับแล้ว แต่ส่งรางวัลไม่สำเร็จ บันทึกคะแนนรอบหน้าเพื่อรับอีกครั้งได้');
      }

      confetti({
        particleCount: 120,
        spread: 80,
        origin: { y: 0.6 },
        colors: ['#41032A', '#D0B5C1', '#F6F2EA', '#1A1A1A'],
        disableForReducedMotion: true
      });

      setClaimStatus('success');
      onSavedRef.current?.();
      fetchLeaderboard();
      if (session?.user) {
        fetchUserProfile(session.user.id);
        fetchUserStats(session.user.id);
      }
    } catch (e) {
      console.error('Failed to submit score:', e);
      setClaimError('ส่งคะแนนไม่สำเร็จ เช็กอินเทอร์เน็ตแล้วลองใหม่');
      setClaimStatus('error');
    }
  };

  const handleRequireLogin = async () => {
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'line',
        options: {
          redirectTo: getAppOrigin() + '/arcade'
        }
      });
      if (error) throw error;
    } catch (e) {
      toast.error('เปิด LINE ไม่ได้ ลองใหม่อีกครั้ง');
    }
  };

  const claimSheet = showClaimModal && (
    <ClaimSheet
      score={claimScore}
      isMember={!!session}
      stats={session ? userStats : undefined}
      status={claimStatus}
      error={claimError}
      result={claimResultMessage}
      lineBusy={lineBusy}
      guestName={guestName}
      onGuestName={setGuestName}
      guestBusy={isSubmittingGuest}
      onGuestSubmit={handleGuestSubmit}
      onLine={handleLineLogin}
      onSave={() => saveScoreToDatabase(claimScore)}
      onClose={closeClaim}
    />
  );

  if (activeGame) {
    const { Game, title } = activeGame;
    return (
      <div id="arcade-lobby-root" className="min-h-screen bg-[var(--brand-plum)] font-sans">
        <Suspense fallback={<GameLoading title={title} />}>
          <Game
            onClaimScore={handleClaimScore}
            onBackToHub={closeGame}
            stats={session ? userStats : undefined}
            locked={showClaimModal}
            musicOff={lofi.playing}
          />
        </Suspense>
        {claimSheet}
      </div>
    );
  }

  const memberName = profile?.nickname || profile?.display_name || 'สมาชิก';
  // Some tables are already named "Table 5" or "โต๊ะ 5"
  const tableLabel = String(activeTableName || activeTableId || '').replace(/^(table|โต๊ะ)\s*/i, '');
  const balance = parseFloat(profile?.xhaus_balance || 0).toFixed(2);

  return (
    <div
      id="arcade-lobby-root"
      className={`min-h-screen flex flex-col font-sans bg-[var(--color-paper-2)] text-[var(--charcoal)] ${lofi.playing ? 'pb-24' : ''}`}
    >
      {activeTableId && (
        <div className="sticky top-0 z-40 border-b-2 border-[var(--charcoal)] bg-[var(--cream)]">
          <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-2 sm:px-6">
            <span className="min-w-0 truncate text-base font-bold leading-relaxed">โต๊ะ {tableLabel}</span>
            <div className="flex shrink-0 gap-2">
              <ArcadeButton kind="secondary" onClick={() => navigate(`/table/${activeTableId}/status`)}>
                กลับหน้าโต๊ะ
              </ArcadeButton>
              <ArcadeButton
                kind="outline"
                onClick={() => {
                  setActiveTableId(null);
                  setActiveTableName('');
                  localStorage.removeItem('active_customer_table_id');
                  localStorage.removeItem('active_customer_table_name');
                }}
              >
                ซ่อน
              </ArcadeButton>
            </div>
          </div>
        </div>
      )}

      <header className="bg-[var(--brand-plum)] text-[var(--cream)]">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link
            to="/"
            aria-label="กลับหน้าแรกของร้านในบ้าน"
            className="flex min-h-12 items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--cream)]"
          >
            <img src="/logo-inbaan-wordmark-cream-96.png" alt="" width="175" height="96" className="h-9 w-auto" />
            <span className="font-pixel text-2xl font-medium leading-none">ARCADE</span>
          </Link>
          {session ? (
            <div className="min-w-0 text-right">
              <p className="truncate text-base leading-relaxed text-[var(--on-plum-2)]">{memberName}</p>
              <p className="font-mono text-lg font-medium leading-tight">{balance} XH</p>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleRequireLogin}
              className="min-h-12 shrink-0 cursor-pointer rounded-2xl border-2 border-[var(--cream)] px-4 text-base font-bold leading-normal transition-transform duration-150 ease-out hover:bg-[var(--brand-plum-2)] active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cream)]"
            >
              เข้าด้วย LINE
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
        <div>
          <h1 className="font-display text-3xl leading-normal">เลือกเกม</h1>
          <p className="text-base leading-relaxed text-[var(--color-muted)]">แตะแล้วเล่นได้เลย ไม่ต้องสมัครสมาชิก</p>
        </div>

        <section className="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6">
          {GAMES.map((game) => (
            <article key={game.id} className={`${CARD} flex flex-col overflow-hidden`} onPointerEnter={game.load}>
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                onClick={() => openGame(game.id)}
                className="block w-full cursor-pointer border-b-2 border-[var(--charcoal)]"
              >
                <ArcadePreview game={game.id} />
              </button>
              <div className="flex items-center justify-between gap-4 p-4 sm:p-5">
                <div className="min-w-0">
                  <h2 className="font-pixel text-2xl font-medium leading-tight">{game.title}</h2>
                  <p className="text-base leading-relaxed text-[var(--color-muted)]">
                    {bests[game.id] > 0 ? (
                      <>
                        สถิติของคุณ <span className="font-mono font-medium text-[var(--charcoal)]">{bests[game.id]}</span>
                      </>
                    ) : (
                      game.tagline
                    )}
                  </p>
                </div>
                <ArcadeButton big onClick={() => openGame(game.id)} aria-label={`เล่น ${game.title}`} className="shrink-0 px-8">
                  เล่น
                </ArcadeButton>
              </div>
            </article>
          ))}
        </section>

        <div className="grid grid-cols-1 items-start gap-4 md:gap-6 lg:grid-cols-[2fr_3fr]">
          <section className={`${CARD} flex flex-col gap-4 p-4 sm:p-5`}>
            <div>
              <h2 className="font-display text-2xl leading-normal">รางวัลวันนี้</h2>
              <p className="text-base leading-relaxed text-[var(--color-muted)]">ทำแต้มจากเกมไหนก็ได้ รับได้วันละครั้ง</p>
            </div>
            <ul className="flex flex-col">
              {REWARD_STEPS.map((step) => (
                <li
                  key={step.target}
                  className="flex min-h-12 items-center gap-3 border-t border-[var(--color-rule)] py-2 text-base leading-normal"
                >
                  <span className="w-20 shrink-0">
                    <span className="font-mono text-lg font-medium">{step.target}</span> แต้ม
                  </span>
                  <span className="flex-1">{step.gives}</span>
                  {session && userStats[step.statKey] && <span className="shrink-0 font-bold text-[var(--brand-plum)]">รับแล้ว</span>}
                </li>
              ))}
            </ul>
            {session ? (
              <div className="flex flex-col gap-2">
                <p className="text-base leading-normal">
                  สัปดาห์นี้ได้แล้ว <span className="font-mono font-medium">{userStats.weeklyTotal}</span> จาก{' '}
                  <span className="font-mono font-medium">{WEEKLY_COIN_CAP}</span> XH
                </p>
                <div className="h-3 overflow-hidden rounded-full border-2 border-[var(--charcoal)]" aria-hidden="true">
                  <div
                    className="h-full bg-[var(--brand-plum)]"
                    style={{ width: `${Math.min(100, (userStats.weeklyTotal / WEEKLY_COIN_CAP) * 100)}%` }}
                  />
                </div>
              </div>
            ) : (
              <p className="text-base leading-relaxed text-[var(--color-muted)]">เข้าด้วย LINE เพื่อรับรางวัล</p>
            )}
          </section>

          <section className={`${CARD} flex flex-col gap-4 p-4 sm:p-5`}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-2xl leading-normal">อันดับเดือนนี้</h2>
                <p className="text-base leading-relaxed text-[var(--color-muted)]">รวมสองเกม เริ่มใหม่ทุกวันที่ 1</p>
              </div>
              <ArcadeButton kind="outline" onClick={() => fetchLeaderboard(true)} disabled={isRefreshing} className="shrink-0">
                รีเฟรช
              </ArcadeButton>
            </div>

            {leaderboard.length > 0 ? (
              <ol
                className="grid grid-cols-1 gap-x-6 sm:grid-flow-col sm:grid-cols-2 sm:grid-rows-[repeat(var(--rows),auto)]"
                style={{ '--rows': Math.ceil(leaderboard.length / 2) }}
              >
                {leaderboard.map((entry, index) => (
                  <li
                    key={entry.id || `rank-${index}`}
                    className="flex min-h-12 items-center gap-3 border-t border-[var(--color-rule)] py-2 text-base"
                  >
                    <span className="w-6 shrink-0 text-right font-mono text-[var(--color-muted)]">{index + 1}</span>
                    <span className={`min-w-0 flex-1 truncate leading-relaxed ${index < 3 ? 'font-bold' : ''}`}>{entry.display_name}</span>
                    <RankBadge score={entry.score} />
                    <span className="w-10 shrink-0 text-right font-mono text-lg font-medium">{entry.score}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="border-t border-[var(--color-rule)] pt-4 text-base leading-relaxed text-[var(--color-muted)]">
                {loading ? 'กำลังโหลดอันดับ' : 'เดือนนี้ยังไม่มีใครขึ้นอันดับ เล่นแล้วบันทึกคะแนนเป็นคนแรกได้เลย'}
              </p>
            )}
            {leaderboard.length > 0 && leaderboard.length < 10 && (
              <p className="text-base leading-relaxed text-[var(--color-muted)]">
                ยังว่างอีก <span className="font-mono">{10 - leaderboard.length}</span> อันดับ
              </p>
            )}
          </section>
        </div>

        <section className={`${CARD} grid grid-cols-1 overflow-hidden md:grid-cols-[2fr_3fr]`}>
          <div className="border-b-2 border-[var(--charcoal)] bg-[var(--charcoal)] md:border-b-0 md:border-r-2">
            <ArcadePreview game="lofi" className="md:h-full md:object-cover" />
          </div>
          <div className="flex flex-col justify-center gap-4 p-4 sm:p-5">
            <div>
              <h2 className="font-pixel text-2xl font-medium leading-tight">HAUS LO-FI</h2>
              <p className="text-base leading-relaxed text-[var(--color-muted)]">
                เพลงคลอเบาๆ พร้อมเสียงแม่น้ำโขง เปิดทิ้งไว้ระหว่างรออาหารหรือนั่งทำงานได้
              </p>
              <p className="mt-1 text-base font-bold leading-relaxed">
                {lofi.playing ? 'กำลังเล่น ' : ''}
                {lofi.track.name}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:max-w-sm">
              <ArcadeButton kind={lofi.playing ? 'outline' : 'secondary'} onClick={lofi.toggle}>
                {lofi.playing ? 'พักเพลง' : 'เปิดเพลง'}
              </ArcadeButton>
              <ArcadeButton
                kind="outline"
                onClick={() => {
                  pixelSound.play('ui_click');
                  setShowStudioModal(true);
                }}
              >
                เลือกเพลง
              </ArcadeButton>
            </div>
          </div>
        </section>
      </main>

      <LofiMiniPlayer lofi={lofi} onOpenStudio={() => setShowStudioModal(true)} />
      <LofiStudio lofi={lofi} open={showStudioModal} onClose={() => setShowStudioModal(false)} />
      {claimSheet}
    </div>
  );
}
