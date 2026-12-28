import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@dissafyt/database';
import { AuthService, HouseCallService } from '@dissafyt/api';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function resolveStaffId(request: NextRequest): Promise<string | null> {
  const authHeader = request.headers.get('authorization');
  let token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    token =
      request.cookies.get('dissafyt_admin_token')?.value ||
      request.cookies.get('dissafyt_pos_token')?.value ||
      null;
  }
  if (!token) return null;
  const authCtx = await AuthService.verifyToken(token);
  if (!authCtx?.userId) return null;

  const admin = getSupabaseAdminClient();
  const { data: staff } = await admin
    .from('staff')
    .select('id')
    .eq('user_id', authCtx.userId)
    .maybeSingle();
  if (staff) return staff.id;

  const userEmail = (authCtx.email || '').toLowerCase();
  const isAdmin =
    userEmail === 'curtislee@dissafyt.com' ||
    userEmail === 'dissafyt@gmail.com' ||
    (authCtx.roles || []).includes('admin');
  if (!isAdmin) return null;

  const { data: firstStaff } = await admin
    .from('staff')
    .select('id')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  return firstStaff?.id || null;
}

/**
 * POST /api/barber/house-calls/[id]
 * Actions: accept | skip | en_route | arrived | verify_pin | rate_client
 */
export async function POST(
  request: NextRequest,
  context: { params: { id: string } }
) {
  const staffId = await resolveStaffId(request);
  if (!staffId) {
    return NextResponse.json({ error: 'Unauthorized specialist session.' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { action, pin, rating } = body;
    const requestId = context.params.id;

    if (action === 'accept') {
      const res = await HouseCallService.acceptOffer(requestId, staffId);
      return NextResponse.json(res, { status: res.success ? 200 : 400 });
    }
    if (action === 'skip') {
      const res = await HouseCallService.skipOffer(requestId, staffId);
      return NextResponse.json(res, { status: res.success ? 200 : 400 });
    }
    if (action === 'en_route' || action === 'arrived') {
      const res = await HouseCallService.updateTripStatus(requestId, staffId, action);
      return NextResponse.json(res, { status: res.success ? 200 : 400 });
    }
    if (action === 'verify_pin') {
      const res = await HouseCallService.verifyPinAndComplete(requestId, staffId, String(pin || ''));
      return NextResponse.json(res, { status: res.success ? 200 : 400 });
    }
    if (action === 'rate_client') {
      const res = await HouseCallService.submitRating({
        requestId,
        role: 'barber',
        rating: Number(rating),
      });
      return NextResponse.json(res, { status: res.success ? 200 : 400 });
    }

    return NextResponse.json({ error: 'Unsupported dispatch action' }, { status: 400 });
  } catch (err: any) {
    console.error('[Barber HouseCall Action POST] Error:', err);
    return NextResponse.json({ success: false, error: err.message || 'Action failed' }, { status: 500 });
  }
}
