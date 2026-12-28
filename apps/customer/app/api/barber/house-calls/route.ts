import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@dissafyt/database';
import { AuthService, HouseCallService } from '@dissafyt/api';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function resolveStaffRecord(request: NextRequest) {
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
  const userEmail = (authCtx.email || '').toLowerCase();
  const { data: staff } = await admin
    .from('staff')
    .select('id, user_id, display_name')
    .eq('user_id', authCtx.userId)
    .maybeSingle();

  if (staff) return { staffId: staff.id, userId: authCtx.userId, isAdmin: false };

  // Admin fallback to first active staff record for testing/management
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

  return firstStaff ? { staffId: firstStaff.id, userId: authCtx.userId, isAdmin: true } : null;
}

/**
 * GET /api/barber/house-calls
 * Returns barber online presence, travel pricing, incoming/active house-call jobs & wallet earnings.
 */
export async function GET(request: NextRequest) {
  const ctx = await resolveStaffRecord(request);
  if (!ctx) {
    return NextResponse.json({ error: 'Unauthorized specialist session.' }, { status: 401 });
  }

  try {
    const dashboard = await HouseCallService.getBarberDispatchDashboard(ctx.staffId);
    return NextResponse.json({ success: true, ...dashboard });
  } catch (err: any) {
    console.error('[Barber HouseCalls GET] Error:', err);
    return NextResponse.json({ error: err.message || 'Failed loading dispatch dashboard' }, { status: 500 });
  }
}

/**
 * PATCH /api/barber/house-calls
 * Toggle GO ONLINE / OFFLINE, enable house calls, update GPS pin, radius, and travel fee rates.
 */
export async function PATCH(request: NextRequest) {
  const ctx = await resolveStaffRecord(request);
  if (!ctx) {
    return NextResponse.json({ error: 'Unauthorized specialist session.' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const res = await HouseCallService.updateBarberPresence({
      staffId: ctx.staffId,
      isOnline: body.isOnline,
      houseCallsEnabled: body.houseCallsEnabled,
      currentLat: body.currentLat !== undefined ? Number(body.currentLat) : undefined,
      currentLng: body.currentLng !== undefined ? Number(body.currentLng) : undefined,
      serviceRadiusKm: body.serviceRadiusKm !== undefined ? Number(body.serviceRadiusKm) : undefined,
      travelBaseFee: body.travelBaseFee !== undefined ? Number(body.travelBaseFee) : undefined,
      travelRatePerKm: body.travelRatePerKm !== undefined ? Number(body.travelRatePerKm) : undefined,
    });

    if (!res.success) {
      return NextResponse.json(res, { status: 400 });
    }
    return NextResponse.json(res);
  } catch (err: any) {
    console.error('[Barber HouseCalls PATCH] Error:', err);
    return NextResponse.json({ success: false, error: err.message || 'Update failed' }, { status: 500 });
  }
}
