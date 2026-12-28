import { getSupabaseAdminClient } from '@dissafyt/database';
import { WhatsAppService } from '../whatsapp/whatsapp-service';
import { AuditService } from '../audit/audit-service';
import { BarbershopService } from '../barbershop/barbershop-service';
import { getCanonicalSiteUrl } from '../config/domains.config';

export const OFFER_WINDOW_SECONDS = 45;
export const DEFAULT_PLATFORM_FEE_PCT = 5;

export interface HouseCallCandidate {
  staffId: string;
  displayName: string;
  phone: string | null;
  distanceKm: number;
  etaMinutes: number;
  travelBaseFee: number;
  travelRatePerKm: number;
  travelFee: number;
  ratingAvg: number;
  ratingCount: number;
}

export interface HouseCallQuote {
  serviceId: string;
  serviceName: string;
  servicePrice: number;
  distanceKm: number;
  etaMinutes: number;
  travelBaseFee: number;
  travelRatePerKm: number;
  travelFee: number;
  platformFeePct: number;
  platformFee: number;
  totalAmount: number;
  barberPayout: number;
  matchedBarber: HouseCallCandidate;
  candidatesCount: number;
}

export interface HouseCallRequestRecord {
  id: string;
  request_number: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  service_id: string | null;
  service_name: string;
  service_price: number;
  client_lat: number;
  client_lng: number;
  client_address: string;
  distance_km: number;
  travel_fee: number;
  platform_fee_pct: number;
  platform_fee: number;
  total_amount: number;
  barber_payout: number;
  payment_method: 'payfast' | 'annual_pass' | 'cash_in_hand';
  payment_status: 'pending' | 'escrow_paid' | 'released' | 'refunded';
  payfast_ref: string | null;
  status:
    | 'searching'
    | 'offered'
    | 'accepted'
    | 'en_route'
    | 'arrived'
    | 'in_progress'
    | 'completed'
    | 'cancelled'
    | 'no_barber_available';
  assigned_staff_id: string | null;
  candidate_queue: HouseCallCandidate[];
  current_candidate_index: number;
  offer_expires_at: string | null;
  arrival_pin: string;
  pin_verified_at: string | null;
  client_rating: number | null;
  client_review: string | null;
  barber_rating_of_client: number | null;
  notes: string | null;
  accepted_at: string | null;
  en_route_at: string | null;
  arrived_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  assigned_staff?: {
    id: string;
    display_name: string;
    phone: string | null;
    avatar_url: string | null;
    rating_avg: number;
    rating_count: number;
  } | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance in kilometers between two GPS points.
 */
export function calculateDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return round2(R * c);
}

/**
 * Transparent Uber-style house-call pricing breakdown.
 * Barber keeps 100% of cut + travel fee; Dissafyt takes platformFeePct (%).
 */
export function calculateHouseCallPricing(params: {
  servicePrice: number;
  distanceKm: number;
  travelBaseFee: number;
  travelRatePerKm: number;
  platformFeePct?: number;
}) {
  const servicePrice = round2(Math.max(0, params.servicePrice));
  const distanceKm = round2(Math.max(0, params.distanceKm));
  const travelBaseFee = round2(Math.max(0, params.travelBaseFee));
  const travelRatePerKm = round2(Math.max(0, params.travelRatePerKm));
  const travelFee = round2(travelBaseFee + distanceKm * travelRatePerKm);
  const barberSubtotal = round2(servicePrice + travelFee);
  const platformFeePct = params.platformFeePct ?? DEFAULT_PLATFORM_FEE_PCT;
  const platformFee = round2(barberSubtotal * (platformFeePct / 100));
  const totalAmount = round2(barberSubtotal + platformFee);
  return {
    servicePrice,
    distanceKm,
    travelBaseFee,
    travelRatePerKm,
    travelFee,
    platformFeePct,
    platformFee,
    totalAmount,
    barberPayout: barberSubtotal,
  };
}

function generateRequestNumber(): string {
  const yr = new Date().getFullYear();
  const rnd = Math.floor(1000 + Math.random() * 9000);
  return `HC-${yr}-${rnd}`;
}

function generateArrivalPin(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function estimateEtaMinutes(distanceKm: number): number {
  return Math.max(10, Math.round(distanceKm * 3.5 + 8));
}

/**
 * Uber-style Mobile House-Call Dispatch Engine.
 * Handles online/offline presence, Haversine matching, 45s offer cascade,
 * explicit travel pricing, 4-digit arrival PIN verification, wallet payouts & two-way ratings.
 */
export class HouseCallService {
  static async findOnlineCandidates(params: {
    clientLat: number;
    clientLng: number;
  }): Promise<HouseCallCandidate[]> {
    const admin = getSupabaseAdminClient();
    const [staffRes, locations] = await Promise.all([
      admin
        .from('staff')
        .select('*')
        .eq('is_active', true)
        .eq('is_online', true)
        .eq('house_calls_enabled', true),
      BarbershopService.listLocations().catch(() => []),
    ]);

    const staffList = staffRes.data || [];
    if (staffList.length === 0) return [];

    const candidates: HouseCallCandidate[] = [];

    for (const s of staffList) {
      const fallbackLoc = locations.find((l) => l.id === s.location_id) || locations[0];
      const lat = s.current_lat !== null && s.current_lat !== undefined ? Number(s.current_lat) : Number(fallbackLoc?.latitude ?? -33.865);
      const lng = s.current_lng !== null && s.current_lng !== undefined ? Number(s.current_lng) : Number(fallbackLoc?.longitude ?? 18.726);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const distanceKm = calculateDistanceKm(params.clientLat, params.clientLng, lat, lng);
      const radiusKm = Number(s.service_radius_km ?? 15);
      if (distanceKm > radiusKm) continue;

      const travelBaseFee = Number(s.travel_base_fee ?? 30);
      const travelRatePerKm = Number(s.travel_rate_per_km ?? 8);
      const travelFee = round2(travelBaseFee + distanceKm * travelRatePerKm);

      candidates.push({
        staffId: s.id,
        displayName: s.display_name,
        phone: s.phone || null,
        distanceKm,
        etaMinutes: estimateEtaMinutes(distanceKm),
        travelBaseFee,
        travelRatePerKm,
        travelFee,
        ratingAvg: Number(s.rating_avg ?? 5),
        ratingCount: Number(s.rating_count ?? 0),
      });
    }

    // Closest first, breaking ties by highest rating
    return candidates.sort((a, b) => {
      if (Math.abs(a.distanceKm - b.distanceKm) > 0.5) return a.distanceKm - b.distanceKm;
      return b.ratingAvg - a.ratingAvg;
    });
  }

  static async estimateHouseCall(params: {
    clientLat: number;
    clientLng: number;
    serviceId: string;
  }): Promise<{ available: boolean; quote?: HouseCallQuote; error?: string }> {
    const admin = getSupabaseAdminClient();
    const { data: service } = await admin
      .from('services')
      .select('id, name, price, is_active')
      .eq('id', params.serviceId)
      .eq('is_active', true)
      .maybeSingle();

    if (!service) {
      return { available: false, error: 'Selected service was not found.' };
    }

    const candidates = await this.findOnlineCandidates({
      clientLat: params.clientLat,
      clientLng: params.clientLng,
    });

    if (candidates.length === 0) {
      return {
        available: false,
        error: 'No mobile barbers are currently online in your area. Try again shortly or book a chair at the studio.',
      };
    }

    const best = candidates[0];
    const pricing = calculateHouseCallPricing({
      servicePrice: Number(service.price),
      distanceKm: best.distanceKm,
      travelBaseFee: best.travelBaseFee,
      travelRatePerKm: best.travelRatePerKm,
    });

    return {
      available: true,
      quote: {
        serviceId: service.id,
        serviceName: service.name,
        servicePrice: pricing.servicePrice,
        distanceKm: pricing.distanceKm,
        etaMinutes: best.etaMinutes,
        travelBaseFee: pricing.travelBaseFee,
        travelRatePerKm: pricing.travelRatePerKm,
        travelFee: pricing.travelFee,
        platformFeePct: pricing.platformFeePct,
        platformFee: pricing.platformFee,
        totalAmount: pricing.totalAmount,
        barberPayout: pricing.barberPayout,
        matchedBarber: best,
        candidatesCount: candidates.length,
      },
    };
  }

  private static async sendOfferToCandidate(request: any, candidate: HouseCallCandidate): Promise<void> {
    if (!candidate.phone) return;
    const siteUrl = getCanonicalSiteUrl();
    const payout = round2(Number(request.service_price) + candidate.travelFee);

    await WhatsAppService.sendInteractiveButtons(
      candidate.phone,
      [
        `🚨 *HOUSE CALL DISPATCH — ${request.request_number}*`,
        ``,
        `• *Client:* ${request.customer_name}`,
        `• *Service:* ${request.service_name}`,
        `• *Distance:* ${candidate.distanceKm} km (~${candidate.etaMinutes} min)`,
        `• *Address:* ${request.client_address}`,
        ``,
        `• *Cut:* R ${Number(request.service_price).toFixed(2)}`,
        `• *Travel Fee:* R ${candidate.travelFee.toFixed(2)}`,
        `• *Your Payout:* *R ${payout.toFixed(2)}*`,
        ``,
        `⏳ *${OFFER_WINDOW_SECONDS}s to accept* — or open ${siteUrl}/barber`,
      ].join('\n'),
      [
        { id: `hc_accept_${request.id}`, title: `✅ Accept R${payout.toFixed(0)}` },
        { id: `hc_skip_${request.id}`, title: '⏭️ Skip' },
      ],
      'New House Call Job'
    ).catch((err) => console.warn('[HouseCallService] Offer WhatsApp alert warn:', err));
  }

  static async createRequest(params: {
    customerId?: string | null;
    customerName: string;
    customerPhone: string;
    customerEmail?: string | null;
    serviceId: string;
    clientLat: number;
    clientLng: number;
    clientAddress: string;
    paymentMethod?: 'payfast' | 'annual_pass' | 'cash_in_hand';
    notes?: string | null;
  }): Promise<{ success: boolean; request?: HouseCallRequestRecord; paymentUrl?: string; error?: string }> {
    const admin = getSupabaseAdminClient();
    const { data: service } = await admin
      .from('services')
      .select('id, name, price, is_active')
      .eq('id', params.serviceId)
      .eq('is_active', true)
      .maybeSingle();

    if (!service) {
      return { success: false, error: 'Selected service not found.' };
    }

    const candidates = await this.findOnlineCandidates({
      clientLat: params.clientLat,
      clientLng: params.clientLng,
    });

    if (candidates.length === 0) {
      return {
        success: false,
        error: 'No mobile barbers are currently online within range of your location.',
      };
    }

    const first = candidates[0];
    const pricing = calculateHouseCallPricing({
      servicePrice: Number(service.price),
      distanceKm: first.distanceKm,
      travelBaseFee: first.travelBaseFee,
      travelRatePerKm: first.travelRatePerKm,
    });

    const arrivalPin = generateArrivalPin();
    const requestNumber = generateRequestNumber();
    const offerExpiresAt = new Date(Date.now() + OFFER_WINDOW_SECONDS * 1000).toISOString();

    const { data: created, error } = await admin
      .from('house_call_requests')
      .insert({
        request_number: requestNumber,
        customer_id: params.customerId || null,
        customer_name: params.customerName.trim(),
        customer_phone: WhatsAppService.formatPhoneNumber(params.customerPhone),
        customer_email: params.customerEmail?.trim().toLowerCase() || null,
        service_id: service.id,
        service_name: service.name,
        service_price: pricing.servicePrice,
        client_lat: params.clientLat,
        client_lng: params.clientLng,
        client_address: params.clientAddress.trim(),
        distance_km: pricing.distanceKm,
        travel_fee: pricing.travelFee,
        platform_fee_pct: pricing.platformFeePct,
        platform_fee: pricing.platformFee,
        total_amount: pricing.totalAmount,
        barber_payout: pricing.barberPayout,
        payment_method: params.paymentMethod || 'payfast',
        payment_status: 'pending',
        status: 'offered',
        assigned_staff_id: first.staffId,
        candidate_queue: candidates,
        current_candidate_index: 0,
        offer_expires_at: offerExpiresAt,
        arrival_pin: arrivalPin,
        notes: params.notes || null,
      })
      .select('*')
      .single();

    if (error || !created) {
      return { success: false, error: error?.message || 'Could not create house-call request.' };
    }

    // Notify Barber #1 immediately via WhatsApp
    await this.sendOfferToCandidate(created, first);

    const paymentUrl = WhatsAppService.generatePayMeLink({
      amount: pricing.totalAmount,
      itemName: `House Call ${requestNumber}: ${service.name} + Travel`,
      customerPhone: params.customerPhone,
      customerName: params.customerName,
    });

    await AuditService.recordLog({
      actor_email: params.customerEmail || `whatsapp:${params.customerPhone}`,
      actor_role: 'customer',
      action: 'house_call.requested',
      entity_type: 'house_call_request',
      entity_id: created.id,
      entity_name: requestNumber,
      changes: {
        serviceName: service.name,
        distanceKm: pricing.distanceKm,
        travelFee: pricing.travelFee,
        totalAmount: pricing.totalAmount,
        candidatesCount: candidates.length,
      },
    }).catch(() => {});

    return {
      success: true,
      request: created as HouseCallRequestRecord,
      paymentUrl,
    };
  }

  /**
   * Advances expired/skipped offers automatically to the next closest online barber.
   */
  static async cascadeOfferIfNeeded(requestId: string): Promise<HouseCallRequestRecord | null> {
    const admin = getSupabaseAdminClient();
    const { data: req } = await admin
      .from('house_call_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();

    if (!req || req.status !== 'offered') return (req as HouseCallRequestRecord) || null;
    if (req.offer_expires_at && new Date(req.offer_expires_at).getTime() > Date.now()) {
      return req as HouseCallRequestRecord;
    }

    return this.advanceToNextCandidate(req);
  }

  private static async advanceToNextCandidate(req: any): Promise<HouseCallRequestRecord> {
    const admin = getSupabaseAdminClient();
    const queue: HouseCallCandidate[] = Array.isArray(req.candidate_queue) ? req.candidate_queue : [];
    const nextIdx = Number(req.current_candidate_index || 0) + 1;

    if (nextIdx >= queue.length) {
      const { data: exhausted } = await admin
        .from('house_call_requests')
        .update({
          status: 'no_barber_available',
          assigned_staff_id: null,
          offer_expires_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', req.id)
        .select('*')
        .single();

      await WhatsAppService.sendTextMessage(
        req.customer_phone,
        `😕 All nearby mobile barbers are currently busy for *${req.request_number}*. Please try again in a few minutes or book a studio chair at ${getCanonicalSiteUrl()}/book.`
      ).catch(() => {});

      return exhausted as HouseCallRequestRecord;
    }

    const next = queue[nextIdx];
    const pricing = calculateHouseCallPricing({
      servicePrice: Number(req.service_price),
      distanceKm: next.distanceKm,
      travelBaseFee: next.travelBaseFee,
      travelRatePerKm: next.travelRatePerKm,
      platformFeePct: Number(req.platform_fee_pct || DEFAULT_PLATFORM_FEE_PCT),
    });
    const offerExpiresAt = new Date(Date.now() + OFFER_WINDOW_SECONDS * 1000).toISOString();

    const { data: updated } = await admin
      .from('house_call_requests')
      .update({
        assigned_staff_id: next.staffId,
        current_candidate_index: nextIdx,
        distance_km: pricing.distanceKm,
        travel_fee: pricing.travelFee,
        platform_fee: pricing.platformFee,
        total_amount: pricing.totalAmount,
        barber_payout: pricing.barberPayout,
        offer_expires_at: offerExpiresAt,
        updated_at: new Date().toISOString(),
      })
      .eq('id', req.id)
      .select('*')
      .single();

    if (updated) {
      await this.sendOfferToCandidate(updated, next);
    }

    return (updated || req) as HouseCallRequestRecord;
  }

  static async acceptOffer(
    requestId: string,
    staffId: string
  ): Promise<{ success: boolean; request?: HouseCallRequestRecord; error?: string }> {
    const admin = getSupabaseAdminClient();
    const { data: req } = await admin
      .from('house_call_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();

    if (!req) return { success: false, error: 'House-call request not found.' };
    if (req.status !== 'offered') return { success: false, error: 'Offer is no longer available.' };
    if (req.assigned_staff_id !== staffId) {
      return { success: false, error: 'This offer has moved to another barber.' };
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error } = await admin
      .from('house_call_requests')
      .update({
        status: 'accepted',
        offer_expires_at: null,
        accepted_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', requestId)
      .select('*')
      .single();

    if (error || !updated) return { success: false, error: error?.message || 'Failed accepting offer.' };

    const { data: barber } = await admin
      .from('staff')
      .select('display_name, phone, rating_avg')
      .eq('id', staffId)
      .maybeSingle();

    const payUrl = WhatsAppService.generatePayMeLink({
      amount: Number(updated.total_amount),
      itemName: `House Call ${updated.request_number}: ${updated.service_name} + Travel`,
      customerPhone: updated.customer_phone,
      customerName: updated.customer_name,
    });

    const trackUrl = `${getCanonicalSiteUrl()}/house-call?id=${updated.id}`;
    await WhatsAppService.sendTextMessage(
      updated.customer_phone,
      [
        `✅ *BARBER ASSIGNED — ${updated.request_number}*`,
        ``,
        `• *Barber:* ${barber?.display_name || 'Your Barber'} (${Number(barber?.rating_avg ?? 5).toFixed(1)}★)`,
        `• *Service:* ${updated.service_name} — R ${Number(updated.service_price).toFixed(2)}`,
        `• *Travel Fee (${updated.distance_km} km):* R ${Number(updated.travel_fee).toFixed(2)}`,
        `• *Platform Fee (${updated.platform_fee_pct}%):* R ${Number(updated.platform_fee).toFixed(2)}`,
        `• *Total:* *R ${Number(updated.total_amount).toFixed(2)}*`,
        ``,
        `🔐 *Your 4-Digit Arrival PIN:* \`${updated.arrival_pin}\``,
        `_Share this PIN with your barber ONLY when they arrive to start your cut._`,
        ``,
        `📍 Track live: ${trackUrl}`,
        updated.payment_status !== 'escrow_paid' && updated.payment_status !== 'released'
          ? `💳 Settle PayFast: ${payUrl}`
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    ).catch(() => {});

    return { success: true, request: updated as HouseCallRequestRecord };
  }

  static async skipOffer(
    requestId: string,
    staffId: string
  ): Promise<{ success: boolean; request?: HouseCallRequestRecord; error?: string }> {
    const admin = getSupabaseAdminClient();
    const { data: req } = await admin
      .from('house_call_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();

    if (!req) return { success: false, error: 'House-call request not found.' };
    if (req.status !== 'offered' || req.assigned_staff_id !== staffId) {
      return { success: false, error: 'Offer already passed or accepted.' };
    }

    const updated = await this.advanceToNextCandidate(req);
    return { success: true, request: updated };
  }

  static async updateTripStatus(
    requestId: string,
    staffId: string,
    nextStatus: 'en_route' | 'arrived'
  ): Promise<{ success: boolean; request?: HouseCallRequestRecord; error?: string }> {
    const admin = getSupabaseAdminClient();
    const nowIso = new Date().toISOString();
    const patch: Record<string, any> = { status: nextStatus, updated_at: nowIso };
    if (nextStatus === 'en_route') patch.en_route_at = nowIso;
    if (nextStatus === 'arrived') patch.arrived_at = nowIso;

    const { data: updated, error } = await admin
      .from('house_call_requests')
      .update(patch)
      .eq('id', requestId)
      .eq('assigned_staff_id', staffId)
      .select('*')
      .single();

    if (error || !updated) return { success: false, error: error?.message || 'Could not update trip status.' };

    const msg =
      nextStatus === 'en_route'
        ? `🚗 *YOUR BARBER IS ON THE WAY* (${updated.request_number})\n\nKeep your 4-digit Arrival PIN handy: \`${updated.arrival_pin}\``
        : `📍 *YOUR BARBER HAS ARRIVED* (${updated.request_number})\n\nGive them your 4-digit Arrival PIN \`${updated.arrival_pin}\` to start your cut.`;

    await WhatsAppService.sendTextMessage(updated.customer_phone, msg).catch(() => {});
    return { success: true, request: updated as HouseCallRequestRecord };
  }

  /**
   * Verifies the 4-digit arrival PIN, completes the job, unlocks barber wallet payout,
   * and sends a two-way rating prompt to the client over WhatsApp.
   */
  static async verifyPinAndComplete(
    requestId: string,
    staffId: string,
    pin: string
  ): Promise<{ success: boolean; request?: HouseCallRequestRecord; error?: string }> {
    const admin = getSupabaseAdminClient();
    const { data: req } = await admin
      .from('house_call_requests')
      .select('*')
      .eq('id', requestId)
      .eq('assigned_staff_id', staffId)
      .maybeSingle();

    if (!req) return { success: false, error: 'Job not found for your account.' };
    if (req.status === 'completed') return { success: true, request: req as HouseCallRequestRecord };
    if (String(req.arrival_pin).trim() !== String(pin).trim()) {
      return { success: false, error: 'Incorrect 4-digit Arrival PIN. Ask the client to check their tracker or WhatsApp.' };
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error } = await admin
      .from('house_call_requests')
      .update({
        status: 'completed',
        payment_status: 'released',
        pin_verified_at: nowIso,
        completed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', requestId)
      .select('*')
      .single();

    if (error || !updated) return { success: false, error: error?.message || 'Could not complete job.' };

    // Unlock barber wallet earnings entry (barber keeps 100% of cut + travel fee)
    await admin.from('barber_wallet_entries').insert({
      staff_id: staffId,
      house_call_id: updated.id,
      entry_type: 'house_call_payout',
      gross_amount: Number(updated.total_amount),
      travel_fee_portion: Number(updated.travel_fee),
      platform_fee_portion: Number(updated.platform_fee),
      net_amount: Number(updated.barber_payout),
      status: 'available',
      notes: `PIN-verified completion ${updated.request_number}`,
    });

    await WhatsAppService.sendInteractiveButtons(
      updated.customer_phone,
      `✂️ *CUT COMPLETE — ${updated.request_number}*\n\nThanks for using Dissafyt House Calls! How was your experience?`,
      [
        { id: `hc_rate_${updated.id}_5`, title: '⭐⭐⭐⭐⭐ 5 Stars' },
        { id: `hc_rate_${updated.id}_4`, title: '⭐⭐⭐⭐ 4 Stars' },
        { id: `hc_rate_${updated.id}_2`, title: '⚠️ Report Issue' },
      ],
      'Rate Your Barber'
    ).catch(() => {});

    return { success: true, request: updated as HouseCallRequestRecord };
  }

  static async submitRating(params: {
    requestId: string;
    role: 'client' | 'barber';
    rating: number;
    review?: string | null;
  }): Promise<{ success: boolean; error?: string }> {
    const cleanRating = Math.max(1, Math.min(5, Math.round(params.rating)));
    const admin = getSupabaseAdminClient();
    const { data: req } = await admin
      .from('house_call_requests')
      .select('*')
      .eq('id', params.requestId)
      .maybeSingle();

    if (!req) return { success: false, error: 'Request not found.' };

    if (params.role === 'client') {
      await admin
        .from('house_call_requests')
        .update({
          client_rating: cleanRating,
          client_review: params.review || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', params.requestId);

      // Recalculate barber rating_avg & rating_count
      if (req.assigned_staff_id) {
        const { data: ratedRows } = await admin
          .from('house_call_requests')
          .select('client_rating')
          .eq('assigned_staff_id', req.assigned_staff_id)
          .not('client_rating', 'is', null);

        const count = ratedRows?.length || 0;
        const avg =
          count > 0
            ? round2(
                (ratedRows || []).reduce((sum, r) => sum + Number(r.client_rating || 0), 0) / count
              )
            : 5;

        await admin
          .from('staff')
          .update({ rating_avg: avg, rating_count: count })
          .eq('id', req.assigned_staff_id);
      }
    } else {
      await admin
        .from('house_call_requests')
        .update({
          barber_rating_of_client: cleanRating,
          updated_at: new Date().toISOString(),
        })
        .eq('id', params.requestId);
    }

    return { success: true };
  }

  static async getRequestWithStaff(requestId: string): Promise<HouseCallRequestRecord | null> {
    await this.cascadeOfferIfNeeded(requestId).catch(() => {});
    const admin = getSupabaseAdminClient();
    const { data } = await admin
      .from('house_call_requests')
      .select('*, assigned_staff:staff(id, display_name, phone, avatar_url, rating_avg, rating_count)')
      .eq('id', requestId)
      .maybeSingle();
    return (data as HouseCallRequestRecord) || null;
  }

  static async updateBarberPresence(params: {
    staffId: string;
    isOnline?: boolean;
    houseCallsEnabled?: boolean;
    currentLat?: number | null;
    currentLng?: number | null;
    serviceRadiusKm?: number;
    travelBaseFee?: number;
    travelRatePerKm?: number;
  }) {
    const admin = getSupabaseAdminClient();
    const patch: Record<string, any> = {};
    if (params.isOnline !== undefined) {
      patch.is_online = Boolean(params.isOnline);
      if (params.isOnline) patch.last_online_at = new Date().toISOString();
    }
    if (params.houseCallsEnabled !== undefined) {
      patch.house_calls_enabled = Boolean(params.houseCallsEnabled);
    }
    if (params.currentLat !== undefined) patch.current_lat = params.currentLat;
    if (params.currentLng !== undefined) patch.current_lng = params.currentLng;
    if (params.serviceRadiusKm !== undefined) patch.service_radius_km = Math.max(1, Number(params.serviceRadiusKm));
    if (params.travelBaseFee !== undefined) patch.travel_base_fee = Math.max(0, Number(params.travelBaseFee));
    if (params.travelRatePerKm !== undefined) patch.travel_rate_per_km = Math.max(0, Number(params.travelRatePerKm));

    const { data, error } = await admin
      .from('staff')
      .update(patch)
      .eq('id', params.staffId)
      .select('id, display_name, is_online, house_calls_enabled, current_lat, current_lng, service_radius_km, travel_base_fee, travel_rate_per_km, rating_avg, rating_count')
      .single();

    if (error) return { success: false, error: error.message };
    return { success: true, staff: data };
  }

  static async getBarberDispatchDashboard(staffId: string) {
    const admin = getSupabaseAdminClient();

    // Cascade any expired offers targeting this barber first
    const { data: openOffers } = await admin
      .from('house_call_requests')
      .select('id')
      .eq('assigned_staff_id', staffId)
      .eq('status', 'offered');
    for (const o of openOffers || []) {
      await this.cascadeOfferIfNeeded(o.id).catch(() => {});
    }

    const [staffRes, jobsRes, walletRes] = await Promise.all([
      admin
        .from('staff')
        .select('id, display_name, is_online, house_calls_enabled, current_lat, current_lng, service_radius_km, travel_base_fee, travel_rate_per_km, rating_avg, rating_count')
        .eq('id', staffId)
        .single(),
      admin
        .from('house_call_requests')
        .select('*')
        .eq('assigned_staff_id', staffId)
        .in('status', ['offered', 'accepted', 'en_route', 'arrived', 'in_progress', 'completed'])
        .order('created_at', { ascending: false })
        .limit(20),
      admin
        .from('barber_wallet_entries')
        .select('*')
        .eq('staff_id', staffId)
        .order('created_at', { ascending: false })
        .limit(30),
    ]);

    const walletEntries = walletRes.data || [];
    const totalAvailable = round2(
      walletEntries
        .filter((e: any) => e.status === 'available')
        .reduce((sum: number, e: any) => sum + Number(e.net_amount || 0), 0)
    );
    const totalTravelEarned = round2(
      walletEntries.reduce((sum: number, e: any) => sum + Number(e.travel_fee_portion || 0), 0)
    );
    const totalPlatformFees = round2(
      walletEntries.reduce((sum: number, e: any) => sum + Number(e.platform_fee_portion || 0), 0)
    );

    return {
      staff: staffRes.data || null,
      jobs: jobsRes.data || [],
      wallet: {
        totalAvailable,
        totalTravelEarned,
        totalPlatformFees,
        entries: walletEntries,
      },
    };
  }
}
