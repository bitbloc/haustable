// Sign-up without LINE: the QR order page and the POS (phone + name), and the login dialog
// (own email + password). Anyone can call this, so it may only ever CREATE a member.
// An existing member is never written to here, whatever the caller sends.
//
// No Deno or network imports: the Supabase admin client is passed in, so vitest can run it.

/** Accounts made from a phone number get a made-up address on this domain. Nobody signs in with it. */
export const PHONE_ACCOUNT_DOMAIN = '@inthehaus.com'

const digitsOnly = (value: unknown) => String(value ?? '').replace(/\D/g, '')

/** A password nobody knows: 32 random bytes. bcrypt reads at most 72 characters. */
export function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

const isEmailTaken = (error: any) =>
  error?.code === 'email_exists' ||
  error?.code === 'user_already_exists' ||
  /already (been )?registered|already exists/i.test(error?.message || '')

export async function registerAccount(admin: any, body: any) {
  const email = String(body?.email ?? '').trim().toLowerCase()
  const profileData = body?.profileData
  const displayName = String(profileData?.display_name ?? '').trim()
  const phone = digitsOnly(profileData?.phone_number)
  if (!email || !profileData) throw new Error('Missing Parameters')
  if (!displayName) throw new Error('กรุณากรอกชื่อ')
  if (phone.length < 9 || phone.length > 10) throw new Error('กรุณากรอกเบอร์โทรศัพท์ให้ถูกต้อง')

  const isPhoneAccount = email.endsWith(PHONE_ACCOUNT_DOMAIN)
  if (isPhoneAccount) {
    if (email !== `${phone}${PHONE_ACCOUNT_DOMAIN}`) throw new Error('Missing Parameters')

    // Same phone again: hand back the member as they are, so the bill can still be linked.
    const { data: existing, error: lookupError } = await admin
      .from('profiles').select('id').eq('phone_number', phone).limit(1).maybeSingle()
    if (lookupError) throw lookupError
    if (existing?.id) return { success: true, userId: existing.id, alreadyMember: true }
  } else if (!body?.password) {
    throw new Error('Missing Parameters')
  }

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    // A phone account never uses the password the caller sent (older POS versions still send one).
    password: isPhoneAccount ? randomPassword() : body.password,
    email_confirm: true,
    user_metadata: { full_name: displayName },
  })
  const userId = created?.user?.id
  if (createError || !userId) {
    if (isEmailTaken(createError)) {
      throw new Error(isPhoneAccount
        ? 'เบอร์นี้เคยสมัครไว้แล้ว กรุณาแจ้งพนักงาน'
        : 'อีเมลนี้สมัครไว้แล้ว กรุณาเข้าสู่ระบบ')
    }
    throw createError || new Error('Failed to create user object')
  }

  // The account was made a moment ago, so this row is ours. The database trigger has usually
  // created it already with the welcome coins; only the form's own fields are filled in.
  // A LINE id is never taken from here: only register_profile, which checks it with LINE, sets it.
  const { error: profileError } = await admin.from('profiles').upsert({
    id: userId,
    role: 'customer',
    display_name: displayName,
    nickname: profileData.nickname || null,
    phone_number: phone,
    birth_day: profileData.birth_day || null,
    birth_month: profileData.birth_month || null,
    gender: profileData.gender || null,
  })
  if (profileError) {
    await admin.auth.admin.deleteUser(userId)
    throw profileError
  }

  return { success: true, userId }
}
