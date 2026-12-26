/**
 * ArcadeClaim.jsx
 * Claims a score from a signed link: checks the link, the member and that they are at the shop.
 */
import React, { useEffect, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabaseClient';
import { generateScoreHash } from './game/utils/scoreHash';
import { getArcadeRank, pixelSound, syncMonthlyArcadeStorage } from './game/utils/pixelSoundEngine';
import { ArcadeButton } from './game/ui/ArcadeScreens';
import { PixelNumber } from './game/ui/PixelNumber';
import { RankBadge } from './ClaimSheet';
import confetti from 'canvas-confetti';
import { toast } from 'sonner';

const SHOP_LAT = 17.39008981227407;
const SHOP_LNG = 104.79292770946343;
const MAX_RADIUS_KM = 1.0; // Allowed radius limit (1 km)

// Haversine formula to calculate distance in km
function getDistanceInKm(lat1, lon1, lat2, lon2) {
  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export default function ArcadeClaim() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  
  // Claim Process States
  const [status, setStatus] = useState('verifying'); // 'verifying' | 'login_required' | 'gps_required' | 'saving' | 'success' | 'error'
  const [errorMessage, setErrorMessage] = useState('');
  const [gpsLoading, setGpsLoading] = useState(false);
  const [claimResultMessage, setClaimResultMessage] = useState('');

  // URL parameters
  const score = searchParams.get('score');
  const ts = searchParams.get('ts');
  const hash = searchParams.get('hash');
  const earnedRank = getArcadeRank(parseInt(score || '0', 10));

  // Verify auth session
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setAuthLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setSession(session);
      setAuthLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  // Run validation checks when authenticated
  useEffect(() => {
    if (authLoading) return;
    if (!session) {
      setStatus('login_required');
      return;
    }
    
    validateAndProcessClaim();
  }, [session, authLoading]);

  const validateAndProcessClaim = async () => {
    // 1. Parameter presence check
    if (!score || !ts || !hash) {
      showError('ลิงก์นี้ใช้ไม่ได้ ลองสแกนจากหน้าจอที่ร้านอีกครั้ง');
      return;
    }

    // 2. Anti-replay double-claim check
    if (localStorage.getItem(`claimed_${hash}`)) {
      showError('คะแนนนี้บันทึกไปแล้ว');
      return;
    }

    // 3. Hash verification
    const expectedHash = generateScoreHash(parseInt(score), parseInt(ts));
    if (hash !== expectedHash) {
      showError('ลิงก์นี้ไม่ตรงกับคะแนน บันทึกไม่ได้');
      return;
    }

    // 4. Expiration check (5 minutes = 300 seconds)
    const now = Math.floor(Date.now() / 1000);
    if (now - parseInt(ts) > 300) {
      showError('QR นี้หมดอายุแล้ว ต้องบันทึกภายใน 5 นาทีหลังเล่นจบ');
      return;
    }

    // 5. Request Geolocation
    requestGpsLocation();
  };

  const requestGpsLocation = () => {
    if (!navigator.geolocation) {
      showError('เบราว์เซอร์นี้บอกตำแหน่งไม่ได้ ลองเปิดด้วยเบราว์เซอร์อื่น');
      return;
    }

    setStatus('gps_required');
    setGpsLoading(true);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const clientLat = position.coords.latitude;
        const clientLng = position.coords.longitude;
        
        const dist = getDistanceInKm(clientLat, clientLng, SHOP_LAT, SHOP_LNG);
        setGpsLoading(false);

        if (dist > MAX_RADIUS_KM) {
          showError(`ตอนนี้คุณอยู่ห่างร้าน ${dist.toFixed(1)} กม. บันทึกได้เมื่ออยู่ใกล้ร้านไม่เกิน ${MAX_RADIUS_KM} กม.`);
        } else {
          // Success! Location verified, write to database
          await saveScoreToDatabase();
        }
      },
      (error) => {
        setGpsLoading(false);
        console.error('GPS permission error:', error);
        showError('ยังไม่ได้รับอนุญาตให้ดูตำแหน่ง เปิดสิทธิ์ตำแหน่งแล้วลองใหม่');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const saveScoreToDatabase = async () => {
    try {
      setStatus('saving');
      
      // Fetch profile to get display_name
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('display_name, nickname')
        .eq('id', session.user.id)
        .single();

      if (profileError) throw profileError;

      const nameToDisplay = profile.nickname || profile.display_name || 'MEMBER';
      const newScore = Math.max(0, Math.floor(parseInt(score, 10) || 0));
      const { monthStartISO } = syncMonthlyArcadeStorage();

      // Check if there is an existing score for this user
      const { data: existingLeaderboard, error: selectError } = await supabase
        .from('leaderboard')
        .select('id, score, created_at')
        .eq('profile_id', session.user.id)
        .maybeSingle();

      if (selectError) throw selectError;

      if (existingLeaderboard) {
        const isStaleMonth = !existingLeaderboard.created_at || new Date(existingLeaderboard.created_at) < new Date(monthStartISO);
        // Update if existing row is from a previous month or new score is higher
        if (isStaleMonth || newScore > (existingLeaderboard.score || 0)) {
          const { error: updateError } = await supabase
            .from('leaderboard')
            .update({
              score: newScore,
              display_name: nameToDisplay,
              created_at: new Date().toISOString()
            })
            .eq('id', existingLeaderboard.id);

          if (updateError) throw updateError;
        }
      } else {
        // Insert new score if none exists
        const { error: insertError } = await supabase
          .from('leaderboard')
          .insert({
            profile_id: session.user.id,
            display_name: nameToDisplay,
            score: newScore,
            created_at: new Date().toISOString()
          });

        if (insertError) throw insertError;
      }

      // Call RPC to securely claim P2E rewards
      const { data: rpcData, error: rpcError } = await supabase
        .rpc('claim_arcade_rewards', { p_score: newScore });

      if (rpcError) throw rpcError;

      const message = rpcData?.message || 'คะแนนขึ้นอันดับแล้ว';
      setClaimResultMessage(message);

      // Lock token locally
      localStorage.setItem(`claimed_${hash}`, 'true');

      pixelSound.play('rank_up');

      // Trigger Confetti Celebration!
      confetti({
        particleCount: 120,
        spread: 80,
        origin: { y: 0.6 },
        colors: ['#41032A', '#D0B5C1', '#F6F2EA', '#1A1A1A'],
        disableForReducedMotion: true
      });

      setStatus('success');
    } catch (e) {
      console.error('Failed to submit score:', e);
      showError('ส่งคะแนนไม่สำเร็จ เช็กอินเทอร์เน็ตแล้วลองใหม่');
    }
  };

  const showError = (msg) => {
    pixelSound.play('warning');
    setErrorMessage(msg);
    setStatus('error');
  };

  const handleLineLogin = async () => {
    try {
      pixelSound.play('ui_click');
      setGpsLoading(true);
      // OAuth sign in directly redirecting back to this exact URL
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'line',
        options: {
          redirectTo: window.location.href
        }
      });
      if (error) throw error;
    } catch (e) {
      setGpsLoading(false);
      toast.error('เปิด LINE ไม่ได้ ลองใหม่อีกครั้ง');
    }
  };

  const goToArcade = () => {
    pixelSound.play('ui_click');
    navigate('/arcade');
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--brand-plum)] p-4 font-sans">
      <main className="flex w-full max-w-[440px] flex-col gap-4 rounded-3xl border-2 border-[var(--charcoal)] bg-[var(--cream)] p-4 text-[var(--charcoal)] sm:p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl leading-normal">
              {status === 'success' ? 'บันทึกคะแนนแล้ว' : status === 'error' ? 'ยังบันทึกไม่สำเร็จ' : 'บันทึกคะแนน'}
            </h1>
            {score && (
              <div className="mt-1 flex items-center gap-2 text-base leading-normal text-[var(--color-muted)]">
                <RankBadge score={parseInt(score, 10) || 0} />
                <span>{earnedRank.titleTh}</span>
              </div>
            )}
          </div>
          {score && <PixelNumber value={parseInt(score, 10) || 0} pixel={5} className="mt-2 shrink-0" />}
        </div>

        {status === 'login_required' && (
          <>
            <p className="text-base leading-relaxed">เข้าด้วย LINE เพื่อบันทึกและรับเหรียญ</p>
            <ArcadeButton big onClick={handleLineLogin} disabled={gpsLoading} className="w-full">
              เข้าด้วย LINE
            </ArcadeButton>
          </>
        )}

        {(status === 'verifying' || status === 'saving') && (
          <p className="text-base leading-relaxed text-[var(--color-muted)]" role="status">
            {status === 'saving' ? 'กำลังบันทึกคะแนน' : 'กำลังตรวจลิงก์'}
          </p>
        )}

        {status === 'gps_required' && (
          <>
            <p className="text-base leading-relaxed">อนุญาตให้ดูตำแหน่ง เพื่อยืนยันว่าคุณอยู่ที่ร้าน</p>
            <ArcadeButton big onClick={requestGpsLocation} disabled={gpsLoading} className="w-full">
              {gpsLoading ? 'กำลังหาตำแหน่ง' : 'ยืนยันตำแหน่ง'}
            </ArcadeButton>
          </>
        )}

        {status === 'success' && (
          <>
            <p className="rounded-2xl bg-[var(--color-paper-2)] p-4 text-base leading-relaxed" role="status">
              {claimResultMessage}
            </p>
            <ArcadeButton big onClick={goToArcade} className="w-full">
              ดูอันดับ
            </ArcadeButton>
          </>
        )}

        {status === 'error' && (
          <>
            <p className="text-base leading-relaxed text-[var(--error-red)]" role="alert">
              {errorMessage}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <ArcadeButton onClick={validateAndProcessClaim}>ลองใหม่</ArcadeButton>
              <ArcadeButton kind="outline" onClick={goToArcade}>
                ไปหน้าเกม
              </ArcadeButton>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
