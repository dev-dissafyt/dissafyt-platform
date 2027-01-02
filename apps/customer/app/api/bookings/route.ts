import { NextRequest, NextResponse } from 'next/server';
import { AuthService, BarbershopService, AdminBarbershopService, PayfastService, getCanonicalSiteUrl } from '@dissafyt/api';
import { getSupabaseAdminClient } from '@dissafyt/database';
import { requireAdminAuth, isAuthFailure } from '@/lib/auth-guard';

export const dynamic = 'force-dynamic';

async function attachBarberAlertStatus(bookings: any[]): Promise<any[]> {
  if (!Array.isArray(bookings) || bookings.length === 0) return bookings;
  try {
    const admin = getSupabaseAdminClient();
    const bookingIds = bookings.map((b: any) => b.id).filter(Boolean);
    if (bookingIds.length === 0) return bookings;

    const { data: logs } = await admin
      .from('audit_logs')
      .select('entity_id, changes, created_at')
      .eq('action', 'barber.booking_notified')
      .in('entity_id', bookingIds)
      .order('created_at', { ascending: false });

    if (!logs || logs.length === 0) return bookings;

    const latestByBooking = new Map<string, any>();
    const waMsgIds: string[] = [];
    for (const log of logs) {
      if (!latestByBooking.has(log.entity_id)) {
        latestByBooking.set(log.entity_id, log);
        const results = (log.changes as any)?.results;
        if (Array.isArray(results)) {
          for (const r of results) {
            if (r?.wa_message_id) waMsgIds.push(String(r.wa_message_id));
          }
        }
      }
    }

    const receiptByMsgId = new Map<string, { status: string; error_message?: string | null }>();
    if (waMsgIds.length > 0) {
      const { data: waRows } = await admin
        .from('whatsapp_messages')
        .select('meta_message_id, status, error_message')
        .in('meta_message_id', waMsgIds);
      for (const row of waRows || []) {
        if (row.meta_message_id) {
          receiptByMsgId.set(row.meta_message_id, {
            status: row.status,
            error_message: row.error_message,
          });
        }
      }
    }

    return bookings.map((b: any) => {
      const log = latestByBooking.get(b.id);
      if (!log) return b;
      const results = (log.changes as any)?.results;
      const first = Array.isArray(results) ? results[0] : null;
      if (!first) return b;

      const receipt = first.wa_message_id ? receiptByMsgId.get(String(first.wa_message_id)) : null;
      let status: 'read' | 'delivered' | 'sent' | 'emailed' | 'failed' = 'failed';
      let error: string | undefined = first.wa_error || receipt?.error_message || undefined;

      if (receipt?.status === 'read') status = 'read';
      else if (receipt?.status === 'delivered') status = 'delivered';
      else if (receipt?.status === 'failed') status = 'failed';
      else if (receipt?.status === 'sent' || first.wa_ok) status = 'sent';
      else if (first.email_ok) status = 'emailed';

      return {
        ...b,
        barber_alert: {
          staff_name: first.staff || b.staff?.display_name || 'Barber',
          status,
          ...(error && status === 'failed' ? { error } : {}),
        },
      };
    });
  } catch (err) {
    console.warn('[Bookings API] attachBarberAlertStatus warning:', err);
    return bookings;
  }
}

/**
 * GET /api/bookings
 * Returns all platform bookings for administrators, or individual appointments for customers.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const hasAdminParams =
      searchParams.has('date') ||
      searchParams.has('staffId') ||
      searchParams.has('status') ||
      searchParams.has('locationId') ||
      searchParams.get('scope') === 'admin' ||
      request.headers.has('x-admin-role');

    // If admin parameters or admin headers are present, verify administrative privileges
    if (hasAdminParams) {
      const auth = await requireAdminAuth(request, 'booking:view');
      if (isAuthFailure(auth)) {
        return auth;
      }

      const date = searchParams.get('date') || undefined;
      const staffId = searchParams.get('staffId') || undefined;
      const status = searchParams.get('status') || undefined;
      const locationId = searchParams.get('locationId') || undefined;

      const bookings = await AdminBarbershopService.listBookings({
        date,
        staffId,
        status,
        locationId,
      });

      return NextResponse.json(await attachBarberAlertStatus(bookings));
    }

    // Otherwise, treat as customer querying their own bookings
    const authHeader = request.headers.get('Authorization');
    let token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;
    if (!token) {
      token = request.cookies.get('dissafyt_admin_token')?.value || null;
    }

    if (!token) {
      return NextResponse.json({ error: 'Unauthorized: login required' }, { status: 401 });
    }

    const authCtx = await AuthService.verifyToken(token);
    if (!authCtx) {
      return NextResponse.json({ error: 'Unauthorized: invalid or expired session' }, { status: 401 });
    }

    const userEmail = (authCtx.email || '').toLowerCase();
    const isAdmin =
      userEmail === 'curtislee@dissafyt.com' ||
      userEmail === 'dissafyt@gmail.com' ||
      (authCtx.roles || []).includes('admin') ||
      (authCtx.roles || []).includes('staff');

    // If an administrator calls /api/bookings without specific filters, return the full platform booking list
    if (isAdmin && searchParams.get('scope') !== 'me') {
      const bookings = await AdminBarbershopService.listBookings({});
      return NextResponse.json(await attachBarberAlertStatus(bookings));
    }

    const bookings = await BarbershopService.getCustomerBookings(authCtx.userId);
    return NextResponse.json(bookings);
  } catch (error: any) {
    console.error('Failed to get bookings:', error);
    return NextResponse.json({ error: 'Failed to retrieve bookings' }, { status: 500 });
  }
}

/**
 * PATCH /api/bookings
 * Updates appointment status (confirmed, completed, cancelled, no_show) and payment status.
 */
export async function PATCH(request: NextRequest) {
  const auth = await requireAdminAuth(request, 'booking:edit');
  if (isAuthFailure(auth)) return auth;

  try {
    const body = await request.json();
    const { id, status, payment_status } = body;

    if (!id) {
      return NextResponse.json({ error: 'Booking ID is required' }, { status: 400 });
    }

    const result = await AdminBarbershopService.updateBookingStatus(
      id,
      status,
      payment_status,
      { email: auth.email, role: auth.role }
    );
    if (!result.success) {
      return NextResponse.json({ error: result.error || 'Failed to update booking status' }, { status: 400 });
    }

    // Trigger assigned barber alert when admin manually confirms or marks a booking paid
    if (status === 'confirmed' || payment_status === 'paid_online' || payment_status === 'paid_in_chair') {
      try {
        const admin = getSupabaseAdminClient();
        const { data: bk } = await admin
          .from('bookings')
          .select('id, staff_id, location_id, start_time, total_amount, payment_status, is_subscription_covered, notes, service:services(name), customer:profiles(full_name, phone)')
          .eq('id', id)
          .maybeSingle();

        if (bk) {
          const rawCust: any = (bk as any).customer;
          const cust = Array.isArray(rawCust) ? rawCust[0] : rawCust;
          const rawSvc: any = (bk as any).service;
          const svc = Array.isArray(rawSvc) ? rawSvc[0] : rawSvc;
          let clientPhone = cust?.phone || null;
          if (!clientPhone && (bk as any).notes) {
            const match = String((bk as any).notes).match(/(?:27|0)\d{9}/);
            if (match) clientPhone = match[0];
          }

          await BarbershopService.notifyAssignedBarberOfBooking({
            bookingId: bk.id,
            staffId: bk.staff_id || null,
            locationId: bk.location_id || 'loc-cpt-flagship',
            customerName: cust?.full_name || 'Client',
            customerPhone: clientPhone,
            serviceName: svc?.name || 'Studio Haircut',
            startTime: bk.start_time,
            totalAmount: Number(bk.total_amount || 0),
            paymentStatus: payment_status || bk.payment_status || 'confirmed',
            isSubscriptionCovered: Boolean(bk.is_subscription_covered),
          });
        }
      } catch (err) {
        console.warn('[Bookings PATCH] Barber notification warning:', err);
      }
    }

    return NextResponse.json({ success: true });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Internal error' }, { status: 500 });
  }
}

/**
 * POST /api/bookings
 * Creates a new barbershop appointment with PayFast online payment or VIP membership coverage.
 */
export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('Authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;

    if (!token) {
      return NextResponse.json(
        { error: 'Please sign in or create an account to book an appointment.' },
        { status: 401 }
      );
    }

    const authCtx = await AuthService.verifyToken(token);
    if (!authCtx) {
      return NextResponse.json({ error: 'Unauthorized: invalid or expired session' }, { status: 401 });
    }

    const body = await request.json();
    const { service_id, staff_id, start_time, notes, payment_choice, location_id } = body;

    if (!service_id || !start_time) {
      return NextResponse.json(
        { error: 'Service ID and Start Time are required.' },
        { status: 400 }
      );
    }

    const result = await BarbershopService.createBooking({
      customer_id: authCtx.userId,
      service_id,
      staff_id: staff_id || null,
      start_time,
      notes,
      location_id: location_id || 'loc-cpt-flagship',
      payment_choice: payment_choice || 'payfast',
    });

    if (!result.success || !result.booking) {
      return NextResponse.json({ error: result.error || 'Failed to confirm booking' }, { status: 400 });
    }

    // If customer selected PayFast and appointment requires upfront payment, generate PayFast form redirect
    let payfast: any = null;
    if (payment_choice === 'payfast' && result.booking.status === 'pending' && Number(result.booking.total_amount) > 0) {
      const siteUrl = getCanonicalSiteUrl();

      const admin = getSupabaseAdminClient();
      const targetLocId = location_id || result.booking.location_id || 'loc-cpt-flagship';
      const { data: locData } = await admin
        .from('locations')
        .select('payfast_merchant_id, payfast_merchant_key, payfast_passphrase, use_custom_payfast')
        .eq('id', targetLocId)
        .maybeSingle();

      const useCustom = Boolean(locData?.use_custom_payfast && locData?.payfast_merchant_id);
      const merchantId = useCustom
        ? locData!.payfast_merchant_id!
        : (process.env.PAYFAST_MERCHANT_ID || process.env.NEXT_PUBLIC_PAYFAST_MERCHANT_ID || '17675995');
      const merchantKey = useCustom && locData!.payfast_merchant_key
        ? locData!.payfast_merchant_key!
        : (process.env.PAYFAST_MERCHANT_KEY || 'c08hjtdezifi4');
      const passphrase = useCustom && locData!.payfast_passphrase
        ? locData!.payfast_passphrase!
        : (process.env.PAYFAST_PASSPHRASE || 'Diss_fyt_Wat07081');

      const { data: profile } = await admin
        .from('profiles')
        .select('full_name, email, phone')
        .eq('id', authCtx.userId)
        .maybeSingle();

      const { data: serviceData } = await admin
        .from('services')
        .select('name')
        .eq('id', service_id)
        .maybeSingle();

      const nameParts = (profile?.full_name || authCtx.email || 'Customer').trim().split(' ');
      const firstName = nameParts[0] || 'Customer';
      const lastName = nameParts.slice(1).join(' ') || '';

      const payfastData: Record<string, string> = {
        merchant_id: merchantId,
        merchant_key: merchantKey,
        return_url: `${siteUrl}/book?confirmed_booking=${result.booking.id}&paid=1`,
        cancel_url: `${siteUrl}/book?cancelled_booking=${result.booking.id}`,
        notify_url: `${siteUrl}/api/payments/payfast-notify`,
        name_first: firstName,
        ...(lastName ? { name_last: lastName } : {}),
        email_address: profile?.email || authCtx.email || '',
        ...(profile?.phone ? { cell_number: profile.phone } : {}),
        m_payment_id: result.booking.id,
        amount: Number(result.booking.total_amount).toFixed(2),
        item_name: `Dissafyt Cut - ${serviceData?.name || 'Haircut'}`,
        ...(result.booking.admin_fee_amount
          ? {
              item_description: `Haircut Service: R ${Number(result.booking.base_service_amount).toFixed(2)}, Platform Admin Fee: R ${Number(result.booking.admin_fee_amount).toFixed(2)}`,
            }
          : {}),
        custom_str1: result.booking.id,
        custom_str2: authCtx.userId,
        custom_str3: 'booking',
        ...(useCustom ? { custom_str4: targetLocId } : {}),
      };

      payfast = PayfastService.createTransactionPayload(payfastData, passphrase);
    }

    return NextResponse.json({
      success: true,
      booking: result.booking,
      payfast,
    });
  } catch (error: any) {
    console.error('Failed to create booking:', error);
    return NextResponse.json({ error: error.message || 'Internal error creating booking' }, { status: 500 });
  }
}
