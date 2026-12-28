import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@dissafyt/database';
import { HouseCallService, WhatsAppService } from '@dissafyt/api';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/house-calls/[id]
 * Live trip tracker polling endpoint (auto-cascades expired 45s offers).
 */
export async function GET(
  _request: NextRequest,
  context: { params: { id: string } }
) {
  try {
    const req = await HouseCallService.getRequestWithStaff(context.params.id);
    if (!req) {
      return NextResponse.json({ error: 'House-call request not found.' }, { status: 404 });
    }

    const paymentUrl = WhatsAppService.generatePayMeLink({
      amount: Number(req.total_amount),
      itemName: `House Call ${req.request_number}: ${req.service_name} + Travel`,
      customerPhone: req.customer_phone,
      customerName: req.customer_name,
    });

    return NextResponse.json({ request: req, paymentUrl });
  } catch (err: any) {
    console.error('[HouseCall GET by id] Error:', err);
    return NextResponse.json({ error: err.message || 'Failed loading tracker' }, { status: 500 });
  }
}

/**
 * PATCH /api/house-calls/[id]
 * Allows client to cancel before arrival or submit their 1-5 star rating after completion.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: { id: string } }
) {
  try {
    const body = await request.json();
    const { action, rating, review } = body;

    if (action === 'rate') {
      const res = await HouseCallService.submitRating({
        requestId: context.params.id,
        role: 'client',
        rating: Number(rating),
        review: review || null,
      });
      return NextResponse.json(res, { status: res.success ? 200 : 400 });
    }

    if (action === 'cancel') {
      const admin = getSupabaseAdminClient();
      const { data: current } = await admin
        .from('house_call_requests')
        .select('status')
        .eq('id', context.params.id)
        .maybeSingle();

      if (!current) {
        return NextResponse.json({ success: false, error: 'Request not found' }, { status: 404 });
      }
      if (current.status === 'completed') {
        return NextResponse.json({ success: false, error: 'Completed house calls cannot be cancelled.' }, { status: 400 });
      }

      await admin
        .from('house_call_requests')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('id', context.params.id);

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
  } catch (err: any) {
    console.error('[HouseCall PATCH] Error:', err);
    return NextResponse.json({ success: false, error: err.message || 'Update failed' }, { status: 500 });
  }
}
