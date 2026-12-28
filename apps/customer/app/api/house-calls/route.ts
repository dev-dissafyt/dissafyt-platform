import { NextRequest, NextResponse } from 'next/server';
import { AuthService, HouseCallService } from '@dissafyt/api';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/house-calls?lat=...&lng=...&serviceId=...
 * Returns live nearby barber match, distance, ETA, explicit travel fee, and total breakdown.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const lat = parseFloat(searchParams.get('lat') || '');
    const lng = parseFloat(searchParams.get('lng') || '');
    const serviceId = searchParams.get('serviceId') || '';

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !serviceId) {
      return NextResponse.json(
        { available: false, error: 'lat, lng, and serviceId are required.' },
        { status: 400 }
      );
    }

    const estimate = await HouseCallService.estimateHouseCall({
      clientLat: lat,
      clientLng: lng,
      serviceId,
    });
    return NextResponse.json(estimate);
  } catch (err: any) {
    console.error('[HouseCalls GET] Error:', err);
    return NextResponse.json({ available: false, error: err.message || 'Estimate failed' }, { status: 500 });
  }
}

/**
 * POST /api/house-calls
 * Dispatches a new Uber-style mobile house-call request to the nearest online barber (45s cascade).
 */
export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const authCtx = token ? await AuthService.verifyToken(token) : null;

    const body = await request.json();
    const {
      customerName,
      customerPhone,
      customerEmail,
      serviceId,
      clientLat,
      clientLng,
      clientAddress,
      paymentMethod,
      notes,
    } = body;

    if (
      !customerName ||
      !customerPhone ||
      !serviceId ||
      !Number.isFinite(Number(clientLat)) ||
      !Number.isFinite(Number(clientLng)) ||
      !clientAddress
    ) {
      return NextResponse.json(
        { success: false, error: 'Name, WhatsApp number, service, GPS location, and address are required.' },
        { status: 400 }
      );
    }

    const result = await HouseCallService.createRequest({
      customerId: authCtx?.userId || null,
      customerName,
      customerPhone,
      customerEmail: customerEmail || authCtx?.email || null,
      serviceId,
      clientLat: Number(clientLat),
      clientLng: Number(clientLng),
      clientAddress,
      paymentMethod: paymentMethod || 'payfast',
      notes: notes || null,
    });

    if (!result.success) {
      return NextResponse.json(result, { status: 400 });
    }

    return NextResponse.json(result, { status: 201 });
  } catch (err: any) {
    console.error('[HouseCalls POST] Error:', err);
    return NextResponse.json({ success: false, error: err.message || 'Dispatch failed' }, { status: 500 });
  }
}
