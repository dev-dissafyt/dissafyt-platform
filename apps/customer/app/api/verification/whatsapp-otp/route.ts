import { NextRequest, NextResponse } from 'next/server';
import { WhatsAppService, AuthService, VerificationService } from '@dissafyt/api';

export const dynamic = 'force-dynamic';

/**
 * POST /api/verification/whatsapp-otp
 * Persistent DB-backed WhatsApp & Email OTP endpoint (survives serverless cold starts).
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { action, channel = 'whatsapp', phone, email, code, userId } = body;

    const targetChannel = channel === 'email' ? 'email' : 'whatsapp';
    const rawTarget = targetChannel === 'email' ? email : phone;

    if (!rawTarget) {
      return NextResponse.json(
        { error: targetChannel === 'email' ? 'Email address is required.' : 'Phone number is required.' },
        { status: 400 }
      );
    }

    // Resolve authenticated caller (optional for pre-signup OTP sends, checked for profile updates)
    const authHeader = request.headers.get('Authorization');
    const jwt =
      (authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null) ||
      request.cookies.get('dissafyt_admin_token')?.value ||
      null;
    const authCtx = jwt ? await AuthService.verifyToken(jwt) : null;
    const isCallerOrAdmin = Boolean(
      userId &&
        authCtx &&
        (authCtx.userId === userId ||
          (authCtx.roles || []).includes('admin') ||
          (authCtx.roles || []).includes('staff') ||
          authCtx.email === 'curtislee@dissafyt.com' ||
          authCtx.email === 'dissafyt@gmail.com')
    );

    if (action === 'send') {
      const sendRes =
        targetChannel === 'email'
          ? await VerificationService.sendEmailOtp(rawTarget, isCallerOrAdmin ? userId : null)
          : await VerificationService.sendWhatsAppOtp(
              WhatsAppService.formatPhoneNumber(rawTarget),
              isCallerOrAdmin ? userId : null
            );

      if (!sendRes.success) {
        return NextResponse.json(
          { error: sendRes.error || `Failed to dispatch ${targetChannel} verification code.` },
          { status: sendRes.rateLimited ? 429 : 500 }
        );
      }

      return NextResponse.json({
        success: true,
        channel: targetChannel,
        expiresAt: sendRes.expiresAt,
        message:
          targetChannel === 'email'
            ? 'Verification code sent to your email.'
            : 'Verification code dispatched to your WhatsApp.',
      });
    }

    if (action === 'verify') {
      if (!code) {
        return NextResponse.json({ error: 'Verification code is required.' }, { status: 400 });
      }

      const verification = await VerificationService.verifyOtp(targetChannel, rawTarget, code, {
        updateProfileUserId: isCallerOrAdmin ? userId : null,
      });

      if (!verification.valid) {
        return NextResponse.json({ error: verification.error }, { status: 400 });
      }

      return NextResponse.json({
        success: true,
        verified: true,
        channel: targetChannel,
        message:
          targetChannel === 'email'
            ? 'Email address successfully verified.'
            : 'Phone number successfully verified via WhatsApp.',
      });
    }

    return NextResponse.json({ error: 'Invalid action. Supported: "send" or "verify"' }, { status: 400 });
  } catch (err: any) {
    console.error('Verification OTP error:', err);
    return NextResponse.json({ error: err.message || 'Internal error processing verification' }, { status: 500 });
  }
}
