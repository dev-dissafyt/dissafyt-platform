import { NextRequest, NextResponse } from 'next/server';
import {
  WhatsAppService,
  WhatsAppStatusEvent,
  WhatsAppSessionService,
  VerificationService,
  DEFAULT_VERIFY_TOKEN,
  WHATSAPP_FLOW_ID,
  WHATSAPP_FLOW_PUBLISHED,
  BarbershopService,
  HouseCallService,
  OmnichannelOrchestrator,
  AuditService,
  GUEST_USER_ID,
  FlowCrypto,
  getCanonicalSiteUrl,
} from '@dissafyt/api';
import { getSupabaseAdminClient } from '@dissafyt/database';

export const dynamic = 'force-dynamic';

const CURTIS_PHONE = process.env.ADMIN_ALERT_PHONE || process.env.HUMAN_WHATSAPP_NUMBER || '27818082570';

const DAY_KEYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

function buildUpcomingOpenDates(operatingHours?: Record<string, any> | null, count = 7): { id: string; title: string; description: string }[] {
  const rows: { id: string; title: string; description: string }[] = [];
  const nowSast = new Date(Date.now() + 2 * 60 * 60 * 1000);

  for (let offset = 0; offset < 21 && rows.length < count; offset++) {
    const candidate = new Date(nowSast.getTime() + offset * 24 * 60 * 60 * 1000);
    const yyyy = candidate.getUTCFullYear();
    const mm = String(candidate.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(candidate.getUTCDate()).padStart(2, '0');
    const dateKey = `${yyyy}-${mm}-${dd}`;
    const dayName = DAY_KEYS[candidate.getUTCDay()];
    const dayRule = operatingHours?.[dayName];

    if (dayRule?.is_closed === true) continue;

    // Skip "Today" if already past 18:00 SAST
    if (offset === 0 && nowSast.getUTCHours() >= 18) continue;

    const label = candidate.toLocaleDateString('en-ZA', {
      timeZone: 'UTC',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
    const hoursDesc = dayRule?.open && dayRule?.close ? `${dayRule.open} – ${dayRule.close} SAST` : 'Open slots';

    rows.push({
      id: `date:${dateKey}`,
      title: offset === 0 ? `Today (${label})` : offset === 1 ? `Tomorrow (${label})` : label,
      description: hoursDesc,
    });
  }

  return rows;
}

function formatBookingDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-ZA', {
    timeZone: 'Africa/Johannesburg',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

async function launchBookingExperience(to: string, header = 'Select Studio Branch'): Promise<void> {
  // Only invoke the WhatsApp Flow popup once published in Meta (silences error_code 131009 while Flow is held in Draft)
  if (WHATSAPP_FLOW_PUBLISHED && WHATSAPP_FLOW_ID) {
    const flowRes = await WhatsAppService.sendBookingFlowMessage(to, WHATSAPP_FLOW_ID);
    if (flowRes.success) return;
    console.warn('[WhatsApp Webhook] Booking Flow send failed, falling back to native picker:', flowRes.error);
  }
  await sendBranchPicker(to, header);
}

async function sendBranchPicker(to: string, header = 'Select Studio Branch'): Promise<void> {
  const locations = (await BarbershopService.listLocations()).filter((l) => l.is_active !== false);

  if (locations.length === 0) {
    await WhatsAppService.sendTextMessage(to, '⚠️ No active studio branches found right now. Please try again shortly.');
    return;
  }

  if (locations.length === 1) {
    await sendServicePicker(to, locations[0].id);
    return;
  }

  await WhatsAppService.sendInteractiveList(
    to,
    `📍 *Step 1 of 4 — Choose Your Branch*\n\nEach studio has its own barbers, hours, and service pricing:`,
    'Pick Branch',
    [
      {
        title: 'Dissafyt Studios',
        rows: locations.slice(0, 10).map((loc) => ({
          id: `loc:${loc.id}`,
          title: loc.name.slice(0, 24),
          description: `${loc.address}${loc.city ? ', ' + loc.city : ''}`.slice(0, 72),
        })),
      },
    ],
    header
  );
}

async function sendServicePicker(to: string, locationId: string): Promise<void> {
  const [locations, services] = await Promise.all([
    BarbershopService.listLocations(),
    BarbershopService.listServices(locationId),
  ]);
  const branch = locations.find((l) => l.id === locationId) || locations[0];
  const activeServices = services.filter((s) => s.is_active && !s.is_subscription);

  if (!branch || activeServices.length === 0) {
    await WhatsAppService.sendTextMessage(to, '⚠️ No services available at that branch right now.');
    await WhatsAppService.sendMainMenu(to);
    return;
  }

  await WhatsAppSessionService.updateSession(to, {
    state: 'booking_select_service',
    context: {
      locationId: branch.id,
      locationName: branch.name,
      locationAddress: branch.address,
      googleMapsUrl: branch.google_maps_url || '',
      adminFeePct: Number((branch as any).admin_fee_pct ?? 5),
    },
  });

  await WhatsAppService.sendInteractiveList(
    to,
    `✂️ *Step 2 of 4 — Pick Service*\n\nStudio: *${branch.name}*\nPrices shown below are specific to this branch (a ${Number((branch as any).admin_fee_pct ?? 5)}% platform fee applies to online PayFast bookings).`,
    'Pick Service',
    [
      {
        title: 'Available Services',
        rows: activeServices.slice(0, 10).map((svc) => ({
          id: `svc:${svc.id}`,
          title: svc.name.slice(0, 24),
          description: `R ${Number(svc.price).toFixed(2)} • ${svc.duration_minutes || 45} mins`,
        })),
      },
    ],
    'Choose Service'
  );
}

async function sendStudiosInfo(to: string): Promise<void> {
  const locations = (await BarbershopService.listLocations()).filter((l) => l.is_active !== false);
  const blocks = locations.map((loc) =>
    [
      `💈 *${loc.name}*`,
      `📍 ${loc.address}${loc.city ? ', ' + loc.city : ''}`,
      loc.operating_hours_display ? `⏰ ${loc.operating_hours_display}` : null,
      loc.phone ? `📞 ${loc.phone}` : null,
      loc.google_maps_url ? `🗺️ ${loc.google_maps_url}` : null,
    ]
      .filter(Boolean)
      .join('\n')
  );

  await WhatsAppService.sendInteractiveButtons(
    to,
    `📍 *DISSAFYT & ACE OF FYT STUDIOS*\n\n${blocks.join('\n\n')}`,
    [
      { id: 'menu_book', title: '✂️ Book Haircut' },
      { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
    ],
    'Studios & Hours'
  );
}

async function handleBookingsLookup(to: string, senderName: string, profileId: string | null): Promise<void> {
  const admin = getSupabaseAdminClient();
  let query = admin
    .from('bookings')
    .select('*, service:services(*), staff:staff(*)')
    .neq('status', 'cancelled')
    .gte('start_time', new Date().toISOString())
    .order('start_time', { ascending: true })
    .limit(1);

  if (profileId) {
    query = query.or(`customer_id.eq.${profileId},notes.ilike.%${to}%`);
  } else {
    query = query.ilike('notes', `%${to}%`);
  }

  const { data: bookings } = await query;
  const activeBooking = bookings?.[0];

  if (!activeBooking) {
    await WhatsAppService.sendSupportOverview(to, senderName, undefined);
    return;
  }

  const locations = await BarbershopService.listLocations();
  const branch = locations.find((l) => l.id === activeBooking.location_id);
  const isUnpaid = activeBooking.payment_status !== 'paid' && Number(activeBooking.total_amount || 0) > 0;
  const buttons: { id: string; title: string }[] = [
    { id: `btn_reschedule_${activeBooking.id}`, title: '🔄 Reschedule' },
    { id: `btn_cancel_${activeBooking.id}`, title: '❌ Cancel Booking' },
    isUnpaid
      ? { id: `btn_pay_${activeBooking.id}`, title: '💳 Pay Now' }
      : { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
  ];

  const body = [
    `💈 *YOUR UPCOMING APPOINTMENT*`,
    ``,
    `• *Ref:* \`${activeBooking.id.slice(0, 8)}\``,
    `• *Studio:* ${branch?.name || 'Dissafyt Studio'}`,
    `• *Service:* ${activeBooking.service?.name || 'Haircut'}`,
    `• *Barber:* ${activeBooking.staff?.display_name || 'Assigned Barber'}`,
    `• *Time:* ${formatBookingDateTime(activeBooking.start_time)} SAST`,
    `• *Status:* ${activeBooking.status === 'confirmed' ? '✅ Confirmed' : activeBooking.status}`,
    `• *Payment:* ${activeBooking.payment_status === 'paid' ? '✅ Paid' : `R ${Number(activeBooking.total_amount || 0).toFixed(2)} due`}`,
    ``,
    `Choose an option below:`,
  ].join('\n');

  await WhatsAppService.sendInteractiveButtons(to, body, buttons, 'My Booking', 'Ace of Fyt');
}

async function handleAccountMenu(
  to: string,
  senderName: string,
  profile: any
): Promise<void> {
  const siteUrl = getCanonicalSiteUrl();

  if (profile && profile.email_verified_at && profile.phone_verified_at) {
    await WhatsAppService.sendInteractiveButtons(
      to,
      [
        `👤 *YOUR DISSAFYT ACCOUNT*`,
        ``,
        `• *Name:* ${profile.full_name || senderName}`,
        `• *Email:* ${profile.email} ✅ Verified`,
        `• *WhatsApp:* +${to} ✅ Verified`,
        ``,
        `Manage orders, Cuts & VIP membership online:`,
        `${siteUrl}/account`,
      ].join('\n'),
      [
        { id: 'menu_book', title: '✂️ Book Haircut' },
        { id: 'menu_bookings', title: '📅 My Bookings' },
        { id: 'menu_pay', title: '💳 PayFast Link' },
      ],
      'Verified Member'
    );
    return;
  }

  await WhatsAppSessionService.updateSession(to, {
    state: 'auth_awaiting_email',
    context: { pendingName: senderName },
  });

  await WhatsAppService.sendTextMessage(
    to,
    [
      `🔐 *LINK & VERIFY YOUR DISSAFYT ACCOUNT*`,
      ``,
      `Because you're messaging us from *+${to}*, your WhatsApp number is already reachable.`,
      ``,
      `Please reply with your *email address* (existing or new). We'll email you a 6-digit verification code so both your email and WhatsApp are verified before we send receipts & reminders.`,
      ``,
      `_Reply *menu* anytime to cancel._`,
    ].join('\n')
  );
}

async function handlePayMenu(to: string, senderName: string, profileId: string | null, bookingId?: string): Promise<void> {
  const admin = getSupabaseAdminClient();
  let booking: any = null;

  if (bookingId) {
    const { data } = await admin
      .from('bookings')
      .select('*, service:services(*)')
      .eq('id', bookingId)
      .maybeSingle();
    booking = data;
  } else {
    let query = admin
      .from('bookings')
      .select('*, service:services(*)')
      .neq('status', 'cancelled')
      .neq('payment_status', 'paid')
      .gte('start_time', new Date().toISOString())
      .order('start_time', { ascending: true })
      .limit(1);

    if (profileId) {
      query = query.or(`customer_id.eq.${profileId},notes.ilike.%${to}%`);
    } else {
      query = query.ilike('notes', `%${to}%`);
    }
    const { data } = await query;
    booking = data?.[0];
  }

  const siteUrl = getCanonicalSiteUrl();
  if (booking && Number(booking.total_amount || 0) > 0) {
    const payUrl = WhatsAppService.generatePayMeLink({
      bookingId: booking.id,
      amount: Number(booking.total_amount),
      itemName: `Ace of Fyt: ${booking.service?.name || 'Appointment'}`,
      customerPhone: to,
      customerName: senderName,
    });

    await WhatsAppService.sendInteractiveButtons(
      to,
      [
        `💳 *PAYFAST LINK — BOOKING \`${booking.id.slice(0, 8)}\`*`,
        ``,
        `• *Service:* ${booking.service?.name || 'Haircut'}`,
        `• *Amount Due:* R ${Number(booking.total_amount).toFixed(2)}`,
        ``,
        `👉 Pay securely (Card / Instant EFT / SnapScan):`,
        `${payUrl}`,
      ].join('\n'),
      [
        { id: 'menu_bookings', title: '📅 View Booking' },
        { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
      ],
      'Secure Checkout'
    );
    return;
  }

  const defaultPayLink = WhatsAppService.generatePayMeLink({
    amount: 120,
    itemName: 'Ace of Fyt Haircut',
    customerPhone: to,
    customerName: senderName,
  });

  await WhatsAppService.sendInteractiveButtons(
    to,
    [
      `💳 *DISSAFYT PAYFAST OPTIONS*`,
      ``,
      `We didn't find an unpaid upcoming booking linked to this number.`,
      ``,
      `• *Quick R120 Haircut Link:* ${defaultPayLink}`,
      `• *Book + Cut Packs Online:* ${siteUrl}/book`,
      `• *Orders & Membership:* ${siteUrl}/account`,
    ].join('\n'),
    [
      { id: 'menu_book', title: '✂️ Book Haircut' },
      { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
    ],
    'PayFast Pay-Me'
  );
}

async function alertCurtis(to: string, senderName: string, message: string): Promise<void> {
  if (CURTIS_PHONE && CURTIS_PHONE !== to) {
    await WhatsAppService.sendTextMessage(CURTIS_PHONE, message).catch((err) =>
      console.warn('[WhatsApp Webhook] Failed alerting Curtis:', err)
    );
  }
}

/**
 * GET /api/whatsapp/webhook
 * Meta WhatsApp Webhook Challenge Verification.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  const configuredToken = process.env.WHATSAPP_VERIFY_TOKEN || DEFAULT_VERIFY_TOKEN;

  if (mode === 'subscribe' && token === configuredToken) {
    console.log('Meta WhatsApp Webhook subscription verified successfully.');
    return new Response(challenge || 'OK', {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    });
  }

  console.warn('WhatsApp webhook verification mismatch.');
  return new Response('Forbidden: Verification token mismatch', { status: 403 });
}

/**
 * POST /api/whatsapp/webhook
 * Handles Meta status receipts, native multi-step interactive booking & verification chat flows,
 * legacy Meta Flow replies, and smart client-to-Curtis concierge forwarding.
 */
export async function POST(request: NextRequest) {
  try {
    const rawBodyText = await request.text();

    // 1. Validate X-Hub-Signature-256 if Meta App Secret is configured
    const hubSignature = request.headers.get('x-hub-signature-256');
    if (!FlowCrypto.validateSignature(rawBodyText, hubSignature)) {
      console.warn('[WhatsApp Webhook] Signature verification failed on X-Hub-Signature-256');
      return new Response('Unauthorized: Signature mismatch', { status: 401 });
    }

    let body: any;
    try {
      body = JSON.parse(rawBodyText);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
    }

    const entry = body.entry?.[0];
    const changes = entry?.changes?.[0];
    const value = changes?.value;

    // 2. Digest outbound delivery status receipts (sent, delivered, read, failed)
    if (Array.isArray(value?.statuses) && value.statuses.length > 0) {
      const statuses = value.statuses as WhatsAppStatusEvent[];
      for (const st of statuses) {
        const firstErr = st.errors?.[0];
        await WhatsAppSessionService.updateDeliveryStatus(
          st.id,
          st.status,
          firstErr?.code ?? null,
          firstErr ? `${firstErr.title}${firstErr.message ? `: ${firstErr.message}` : ''}` : null
        );

        if (st.status === 'failed') {
          console.warn(`[WhatsApp Delivery Failed] Message ${st.id} -> ${st.recipient_id}:`, st.errors);
          await AuditService.recordLog({
            actor_id: null,
            actor_email: `${st.recipient_id}@whatsapp.dissafyt.com`,
            actor_role: 'customer',
            action: 'whatsapp.delivery_failed',
            entity_type: 'whatsapp_message',
            entity_id: st.id,
            entity_name: st.recipient_id,
            changes: {
              status: st.status,
              errors: st.errors || [],
              conversation: st.conversation,
              timestamp: st.timestamp,
            },
          }).catch(() => {});
        }
      }

      if (!value?.messages || value.messages.length === 0) {
        return NextResponse.json({ status: 'statuses_processed', count: statuses.length }, { status: 200 });
      }
    }

    if (!value?.messages || value.messages.length === 0) {
      return NextResponse.json({ status: 'ignored' }, { status: 200 });
    }

    const message = value.messages[0];
    const contact = value.contacts?.[0];
    const fromPhone = message.from;
    const senderName = contact?.profile?.name || 'Valued Client';
    const messageType = message.type;
    const rawReferral = message.referral || null;
    const entryContext = rawReferral
      ? {
          source_type: rawReferral.source_type || 'ad',
          source_id: rawReferral.source_id ? String(rawReferral.source_id) : undefined,
          source_url: rawReferral.source_url ? String(rawReferral.source_url) : undefined,
          headline: rawReferral.headline ? String(rawReferral.headline) : undefined,
          body: rawReferral.body ? String(rawReferral.body) : undefined,
          media_type: rawReferral.media_type ? String(rawReferral.media_type) : undefined,
          image_url: rawReferral.image_url ? String(rawReferral.image_url) : undefined,
          ctwa_clid: rawReferral.ctwa_clid ? String(rawReferral.ctwa_clid) : undefined,
          captured_at: new Date().toISOString(),
        }
      : null;

    console.log(`[WhatsApp Inbound] From: ${fromPhone} (${senderName}), Type: ${messageType}`);

    // Mark message read immediately (blue double-ticks)
    if (message.id) {
      WhatsAppService.markMessageAsRead(message.id).catch(() => {});
    }

    const inboundSummary =
      messageType === 'text'
        ? message.text?.body || ''
        : messageType === 'interactive'
          ? message.interactive?.button_reply?.title ||
            message.interactive?.list_reply?.title ||
            (message.interactive?.type === 'nfm_reply' ? 'WhatsApp Flow Submitted' : 'Interactive Reply')
          : messageType === 'button'
            ? message.button?.text || message.button?.payload || 'Template Quick Reply'
            : `[${messageType} message]`;

    // Persist inbound message in ledger & audit log
    WhatsAppSessionService.logMessage({
      phone: fromPhone,
      direction: 'inbound',
      meta_message_id: message.id || null,
      message_type: messageType,
      body: inboundSummary,
      status: 'received',
    }).catch(() => {});

    AuditService.recordLog({
      actor_id: null,
      actor_email: `${fromPhone}@whatsapp.dissafyt.com`,
      actor_role: 'customer',
      action: 'whatsapp.inbound_message',
      entity_type: 'whatsapp_conversation',
      entity_id: fromPhone,
      entity_name: senderName,
      changes: {
        message_id: message.id,
        message_type: messageType,
        summary: inboundSummary.slice(0, 500),
        timestamp: message.timestamp,
      },
    }).catch((err) => console.warn('[WhatsApp Webhook] Inbound audit digest warning:', err));

    // Load linked profile & persistent session state
    const [profile, session] = await Promise.all([
      VerificationService.findProfileByPhone(fromPhone),
      WhatsAppSessionService.getSession(fromPhone),
    ]);

    const effectiveProfileId = profile?.id || session.profile_id || null;
    WhatsAppSessionService.updateSession(fromPhone, {
      touchInbound: true,
      ...(profile?.id && !session.profile_id ? { profile_id: profile.id } : {}),
    }).catch(() => {});

    // Log EVERY WhatsApp inbound event into unified conversations (masking OTP codes so secrets never appear in Inbox)
    const isOtpInput =
      session.state === 'auth_awaiting_email_code' && /^\d{6}$/.test(inboundSummary.trim());
    const safeInboundSummary = isOtpInput
      ? '[6-digit verification code submitted]'
      : inboundSummary;
    const actionPreviewId =
      messageType === 'interactive' && message.interactive?.type === 'list_reply'
        ? message.interactive.list_reply?.id || null
        : messageType === 'interactive' && message.interactive?.type === 'button_reply'
          ? message.interactive.button_reply?.id || null
          : null;

    const unifiedConvId = await OmnichannelOrchestrator.logEvent({
      tenantId: 'dissafyt',
      channel: 'whatsapp',
      fromAddress: fromPhone,
      profileId: effectiveProfileId,
      direction: 'inbound',
      role: 'user',
      body: safeInboundSummary || `[${messageType}]`,
      entryContext,
      metadata: {
        ...(message.id ? { message_id: message.id } : {}),
        message_type: messageType,
        ...(actionPreviewId ? { action_id: actionPreviewId } : {}),
        ...(rawReferral ? { referral: rawReferral } : {}),
      },
    });

    // =========================================================================
    // CASE 1: Native Interactive List Reply OR Button Reply
    // =========================================================================
    const actionId: string | null =
      messageType === 'interactive' && message.interactive?.type === 'list_reply'
        ? message.interactive.list_reply?.id || null
        : messageType === 'interactive' && message.interactive?.type === 'button_reply'
          ? message.interactive.button_reply?.id || null
          : null;

    if (actionId) {
      // --- Main Menu / Legacy Button Aliases ---
      if (actionId === 'menu_book' || actionId === 'btn_book_flow' || actionId === 'btn_book') {
        await launchBookingExperience(fromPhone);
        return NextResponse.json({ status: 'booking_launched' }, { status: 200 });
      }

      if (actionId === 'menu_bookings' || actionId === 'btn_support') {
        await handleBookingsLookup(fromPhone, senderName, effectiveProfileId);
        return NextResponse.json({ status: 'bookings_sent' }, { status: 200 });
      }

      if (actionId === 'menu_account' || actionId === 'btn_signup_flow') {
        await handleAccountMenu(fromPhone, senderName, profile);
        return NextResponse.json({ status: 'account_menu_sent' }, { status: 200 });
      }

      if (actionId === 'menu_pay') {
        await handlePayMenu(fromPhone, senderName, effectiveProfileId);
        return NextResponse.json({ status: 'pay_menu_sent' }, { status: 200 });
      }

      if (actionId.startsWith('btn_pay_')) {
        await handlePayMenu(fromPhone, senderName, effectiveProfileId, actionId.replace('btn_pay_', ''));
        return NextResponse.json({ status: 'booking_pay_link_sent' }, { status: 200 });
      }

      if (actionId === 'menu_house_call') {
        const siteUrl = getCanonicalSiteUrl();
        await WhatsAppService.sendTextMessage(
          fromPhone,
          [
            `🏠 *DISSAFYT MOBILE HOUSE CALL*`,
            ``,
            `Tap the *+* / *paperclip* button -> *Location* -> *Send your current location* right here in WhatsApp to see the nearest online barber, ETA, and live travel fee!`,
            ``,
            `Or request on the web:`,
            `${siteUrl}/house-call`,
          ].join('\n')
        );
        return NextResponse.json({ status: 'house_call_prompt_sent' }, { status: 200 });
      }

      if (actionId.startsWith('hc_accept_') || actionId.startsWith('hc_skip_')) {
        const isAccept = actionId.startsWith('hc_accept_');
        const requestId = actionId.replace(isAccept ? 'hc_accept_' : 'hc_skip_', '');
        const cleanPhone = WhatsAppService.formatPhoneNumber(fromPhone);
        const localPhone = cleanPhone.startsWith('27') ? `0${cleanPhone.slice(2)}` : cleanPhone;
        const admin = getSupabaseAdminClient();
        const { data: staff } = await admin
          .from('staff')
          .select('id, display_name')
          .or(`phone.eq.${cleanPhone},phone.eq.+${cleanPhone},phone.eq.${localPhone}`)
          .limit(1)
          .maybeSingle();

        if (!staff) {
          await WhatsAppService.sendTextMessage(fromPhone, '⚠️ Your WhatsApp number is not linked to an active barber profile.');
          return NextResponse.json({ status: 'hc_staff_not_found' }, { status: 200 });
        }

        const res = isAccept
          ? await HouseCallService.acceptOffer(requestId, staff.id)
          : await HouseCallService.skipOffer(requestId, staff.id);

        await WhatsAppService.sendTextMessage(
          fromPhone,
          res.success
            ? isAccept
              ? `✅ *Accepted!* The client has received your details & 4-digit Arrival PIN. Open ${getCanonicalSiteUrl()}/barber to mark En Route, Arrived, and verify the PIN.`
              : `⏭️ Offer skipped — passed to the next closest barber.`
            : `⚠️ ${res.error || 'Could not update offer.'}`
        );
        return NextResponse.json({ status: isAccept ? 'hc_accepted' : 'hc_skipped' }, { status: 200 });
      }

      if (actionId.startsWith('hc_rate_')) {
        const rest = actionId.replace('hc_rate_', '');
        const lastUnderscore = rest.lastIndexOf('_');
        const reqId = rest.slice(0, lastUnderscore);
        const stars = parseInt(rest.slice(lastUnderscore + 1), 10) || 5;
        await HouseCallService.submitRating({ requestId: reqId, role: 'client', rating: stars });
        await WhatsAppService.sendTextMessage(fromPhone, `🙏 Thanks for rating your cut *${stars}/5 stars*!`);
        return NextResponse.json({ status: 'hc_rated' }, { status: 200 });
      }

      if (actionId === 'menu_locations' || actionId === 'btn_studio_info') {
        await sendStudiosInfo(fromPhone);
        return NextResponse.json({ status: 'studios_info_sent' }, { status: 200 });
      }

      if (actionId === 'menu_curtis' || actionId === 'btn_talk_curtis') {
        if (unifiedConvId) {
          await OmnichannelOrchestrator.setHandover(unifiedConvId, 'Customer tapped Talk with Curtis on WhatsApp');
        }
        const inboxLink = unifiedConvId
          ? `\n*Open Inbox:* https://admin.dissafyt.com/inbox?c=${unifiedConvId}`
          : '';
        await WhatsAppService.sendTextMessage(
          fromPhone,
          `🔥 *CONNECTED WITH CURTIS*\n\nHi *${senderName}*, Curtis has been notified and will jump straight into this chat shortly!\n\nReply here with any styling requests or questions.`
        );
        await alertCurtis(
          fromPhone,
          senderName,
          `🚨 *CLIENT CONCIERGE REQUEST*\n\n*${senderName}* (+${fromPhone}) tapped *Talk with Curtis* on WhatsApp!${inboxLink}\n\n👉 Reply: https://wa.me/${fromPhone}`
        );
        await AuditService.recordLog({
          actor_email: `whatsapp:${fromPhone}`,
          actor_role: 'customer',
          action: 'whatsapp.talk_to_curtis_requested',
          entity_type: 'whatsapp_conversation',
          entity_id: fromPhone,
          changes: { senderName, fromPhone, requested_at: new Date().toISOString() },
        }).catch(() => {});
        return NextResponse.json({ status: 'curtis_alerted' }, { status: 200 });
      }

      if (actionId === 'btn_on_my_way') {
        await WhatsAppService.sendTextMessage(
          fromPhone,
          `💈 *Awesome!* Your chair is being prepped. See you shortly!`
        );
        return NextResponse.json({ status: 'acknowledged' }, { status: 200 });
      }

      if (actionId === 'btn_review_5') {
        await AuditService.recordLog({
          actor_email: `whatsapp:${fromPhone}`,
          actor_role: 'customer',
          action: 'whatsapp.quick_5_star_review',
          entity_type: 'customer_review',
          entity_id: fromPhone,
          changes: { rating: 5, senderName },
        }).catch(() => {});
        await WhatsAppService.sendInteractiveButtons(
          fromPhone,
          `⭐⭐⭐⭐⭐ *THANK YOU, ${senderName.toUpperCase()}!*\n\nWe appreciate you! Use code *FYTVIP10* on your next visit.`,
          [
            { id: 'menu_book', title: '✂️ Book Haircut' },
            { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
          ],
          '5-Star Review'
        );
        return NextResponse.json({ status: 'quick_review_handled' }, { status: 200 });
      }

      if (actionId === 'btn_review_flow') {
        await WhatsAppService.sendTextMessage(
          fromPhone,
          `⭐ Reply with your rating (1–5) and a quick note about your cut — Curtis reads every message personally.`
        );
        return NextResponse.json({ status: 'review_prompted' }, { status: 200 });
      }

      // --- Native Booking Step 1 -> 2 (Location Selected -> Services) ---
      if (actionId.startsWith('loc:')) {
        const locationId = actionId.replace('loc:', '');
        await sendServicePicker(fromPhone, locationId);
        return NextResponse.json({ status: 'service_picker_sent' }, { status: 200 });
      }

      // --- Native Booking Step 2 -> EXPRESS SLOT PICKER (Next open slots across upcoming days in ONE list!) ---
      if (actionId.startsWith('svc:')) {
        const serviceId = actionId.replace('svc:', '');
        const ctx = session.context || {};
        const locations = await BarbershopService.listLocations();
        const branch = locations.find((l) => l.id === ctx.locationId) || locations[0];
        const services = await BarbershopService.listServices(branch?.id);
        const service = services.find((s) => s.id === serviceId);

        if (!branch || !service) {
          await sendBranchPicker(fromPhone, 'Start Booking Again');
          return NextResponse.json({ status: 'booking_restarted' }, { status: 200 });
        }

        const upcomingDays = buildUpcomingOpenDates((branch as any).operating_hours, 5);
        await WhatsAppSessionService.updateSession(fromPhone, {
          state: 'booking_select_slot',
          context: {
            ...ctx,
            locationId: branch.id,
            locationName: branch.name,
            locationAddress: branch.address,
            googleMapsUrl: branch.google_maps_url || '',
            adminFeePct: Number((branch as any).admin_fee_pct ?? 5),
            serviceId: service.id,
            serviceName: service.name,
            basePrice: Number(service.price),
            durationMinutes: Number(service.duration_minutes || 45),
          },
        });

        // Query the next 5 open days in parallel to show the soonest available slots immediately
        const dayResults = await Promise.all(
          upcomingDays.map(async (d) => {
            const dateStr = d.id.replace('date:', '');
            const res = await BarbershopService.getAvailableSlots({
              date: dateStr,
              serviceId: service.id,
              locationId: branch.id,
            });
            return { dayLabel: d.title.replace(/\s*\(.*\)/, ''), fullLabel: d.title, dateStr, slots: res.slots || [] };
          })
        );

        const expressRows: { id: string; title: string; description: string }[] = [];
        for (const day of dayResults) {
          for (const sl of day.slots) {
            if (expressRows.length >= 9) break;
            const barberName = sl.availableStaff?.[0]?.display_name;
            expressRows.push({
              id: `xslot:${day.dateStr}|${sl.time}`,
              title: `${day.dayLabel} ${sl.time}`.slice(0, 24),
              description: `${day.dateStr}${barberName ? ` • ${barberName}` : ''}`.slice(0, 72),
            });
          }
          if (expressRows.length >= 9) break;
        }

        if (expressRows.length === 0) {
          await WhatsAppService.sendInteractiveList(
            fromPhone,
            `📅 *Pick a Day*\n\n• *Studio:* ${branch.name}\n• *Service:* ${service.name} (R ${Number(service.price).toFixed(2)})`,
            'Pick Day',
            [{ title: 'Upcoming Open Days', rows: buildUpcomingOpenDates((branch as any).operating_hours, 7) }],
            'Choose Date'
          );
          return NextResponse.json({ status: 'date_picker_sent' }, { status: 200 });
        }

        // Row #10 lets users jump to any specific upcoming day if they don't want the soonest slots
        expressRows.push({
          id: `otherday:${service.id}`,
          title: '📅 Pick Another Day',
          description: 'Browse dates further ahead',
        });

        await WhatsAppService.sendInteractiveList(
          fromPhone,
          `⚡ *Next Open Slots — ${service.name}*\n\n• *Studio:* ${branch.name}\n• *Price:* R ${Number(service.price).toFixed(2)}\n\nTap a time below to confirm instantly:`,
          'Pick Time',
          [{ title: 'Soonest Available (SAST)', rows: expressRows }],
          'Choose Time'
        );
        return NextResponse.json({ status: 'express_slots_sent' }, { status: 200 });
      }

      // --- Optional "Pick Another Day" list ---
      if (actionId.startsWith('otherday:')) {
        const ctx = session.context || {};
        const locations = await BarbershopService.listLocations();
        const branch = locations.find((l) => l.id === ctx.locationId) || locations[0];
        const dateRows = buildUpcomingOpenDates((branch as any)?.operating_hours, 10);

        await WhatsAppService.sendInteractiveList(
          fromPhone,
          `📅 *Pick Your Preferred Day*\n\n• *Studio:* ${ctx.locationName || branch?.name}\n• *Service:* ${ctx.serviceName || 'Haircut'}`,
          'Pick Day',
          [{ title: 'Upcoming Open Days', rows: dateRows }],
          'Choose Date'
        );
        return NextResponse.json({ status: 'date_picker_sent' }, { status: 200 });
      }

      // --- Native Booking Step 3 -> 4 (Date Selected -> Available Time Slots) ---
      if (actionId.startsWith('date:')) {
        const dateStr = actionId.replace('date:', '');
        const ctx = session.context || {};

        if (!ctx.serviceId || !ctx.locationId) {
          await sendBranchPicker(fromPhone, 'Start Booking');
          return NextResponse.json({ status: 'booking_restarted' }, { status: 200 });
        }

        const slotResult = await BarbershopService.getAvailableSlots({
          date: dateStr,
          serviceId: ctx.serviceId,
          locationId: ctx.locationId,
        });

        if (!slotResult.slots || slotResult.slots.length === 0) {
          await WhatsAppService.sendInteractiveButtons(
            fromPhone,
            `😕 No open slots left on *${dateStr}* at *${ctx.locationName}*.\n\nTry another day or chat with Curtis to fit you in.`,
            [
              { id: `svc:${ctx.serviceId}`, title: '📅 Pick Another Day' },
              { id: 'btn_talk_curtis', title: '💬 Ask Curtis' },
            ],
            'Fully Booked'
          );
          return NextResponse.json({ status: 'no_slots' }, { status: 200 });
        }

        await WhatsAppSessionService.updateSession(fromPhone, {
          state: 'booking_select_slot',
          context: { ...ctx, date: dateStr },
        });

        await WhatsAppService.sendInteractiveList(
          fromPhone,
          `⏰ *Step 4 of 4 — Pick Your Time (${dateStr})*\n\n• *Studio:* ${ctx.locationName}\n• *Service:* ${ctx.serviceName}`,
          'Pick Time',
          [
            {
              title: 'Available Slots (SAST)',
              rows: slotResult.slots.slice(0, 10).map((sl) => ({
                id: `slot:${sl.time}`,
                title: `${sl.time} SAST`,
                description: sl.availableStaff?.[0]?.display_name
                  ? `With ${sl.availableStaff[0].display_name}`
                  : 'Available barber',
              })),
            },
          ],
          'Choose Time Slot'
        );
        return NextResponse.json({ status: 'slot_picker_sent' }, { status: 200 });
      }

      // --- Native Booking Step 4 -> Confirmation Summary (supports both xslot:YYYY-MM-DD|HH:MM and slot:HH:MM) ---
      if (actionId.startsWith('xslot:') || actionId.startsWith('slot:')) {
        const ctx = session.context || {};
        let dateStr = ctx.date;
        let timeStr = '';

        if (actionId.startsWith('xslot:')) {
          const [dPart, tPart] = actionId.replace('xslot:', '').split('|');
          dateStr = dPart;
          timeStr = tPart;
        } else {
          timeStr = actionId.replace('slot:', '');
        }

        if (!ctx.serviceId || !ctx.locationId || !dateStr || !timeStr) {
          await sendBranchPicker(fromPhone, 'Start Booking');
          return NextResponse.json({ status: 'booking_restarted' }, { status: 200 });
        }

        const slotResult = await BarbershopService.getAvailableSlots({
          date: dateStr,
          serviceId: ctx.serviceId,
          locationId: ctx.locationId,
        });
        const chosen = slotResult.slots?.find((s) => s.time === timeStr);
        const barber = chosen?.availableStaff?.[0];

        const basePrice = Number(ctx.basePrice || 0);
        const feePct = Number(ctx.adminFeePct ?? 5);
        const feeAmount = Math.round(basePrice * (feePct / 100) * 100) / 100;
        const totalAmount = Math.round((basePrice + feeAmount) * 100) / 100;

        await WhatsAppSessionService.updateSession(fromPhone, {
          state: 'booking_confirm',
          context: {
            ...ctx,
            date: dateStr,
            time: timeStr,
            startTimeIso: chosen?.startTime || `${dateStr}T${timeStr}:00+02:00`,
            staffId: barber?.id || null,
            staffName: barber?.display_name || 'Assigned Barber',
            feeAmount,
            totalAmount,
          },
        });

        await WhatsAppService.sendInteractiveButtons(
          fromPhone,
          [
            `✅ *CONFIRM YOUR BOOKING*`,
            ``,
            `• *Studio:* ${ctx.locationName}`,
            `• *Service:* ${ctx.serviceName}`,
            `• *Barber:* ${barber?.display_name || 'Assigned Barber'}`,
            `• *Date & Time:* ${dateStr} at ${timeStr} SAST`,
            ``,
            `• *Service Price:* R ${basePrice.toFixed(2)}`,
            `• *Platform Admin Fee (${feePct}%):* R ${feeAmount.toFixed(2)}`,
            `• *Total Due:* *R ${totalAmount.toFixed(2)}*`,
            ``,
            `Tap *Confirm* below to lock in your chair & receive your PayFast link:`,
          ].join('\n'),
          [
            { id: 'btn_confirm_booking', title: `✅ Confirm R${totalAmount.toFixed(0)}` },
            { id: 'menu_book', title: '🔄 Start Over' },
            { id: 'btn_talk_curtis', title: '💬 Ask Curtis' },
          ],
          'Review Booking'
        );
        return NextResponse.json({ status: 'booking_review_sent' }, { status: 200 });
      }

      // --- Finalize Booking Creation ---
      if (actionId === 'btn_confirm_booking') {
        const ctx = session.context || {};
        if (!ctx.serviceId || !ctx.locationId || !ctx.startTimeIso) {
          await sendBranchPicker(fromPhone, 'Start Booking');
          return NextResponse.json({ status: 'booking_restarted' }, { status: 200 });
        }

        const bookingResult = await BarbershopService.createBooking({
          customer_id: effectiveProfileId || GUEST_USER_ID,
          service_id: ctx.serviceId,
          staff_id: ctx.staffId || null,
          start_time: ctx.startTimeIso,
          location_id: ctx.locationId,
          notes: `Booked via WhatsApp Chat by ${senderName} (${fromPhone})`,
          payment_choice: 'payfast',
        });

        await WhatsAppSessionService.resetSession(fromPhone, effectiveProfileId);

        if (bookingResult.success && bookingResult.booking) {
          const booking = bookingResult.booking as any;
          const amount = Number(booking.total_amount || ctx.totalAmount || ctx.basePrice || 120);
          await WhatsAppService.sendBookingConfirmation(fromPhone, {
            id: booking.id,
            customerName: profile?.full_name || senderName,
            serviceName: ctx.serviceName || 'Haircut',
            barberName: ctx.staffName || 'Assigned Barber',
            dateTimeFormatted: formatBookingDateTime(booking.start_time || ctx.startTimeIso),
            amount,
            locationName: ctx.locationName,
            locationAddress: ctx.locationAddress,
            googleMapsUrl: ctx.googleMapsUrl,
          });

          await alertCurtis(
            fromPhone,
            senderName,
            `✂️ *NEW WHATSAPP BOOKING*\n\n• *Client:* ${senderName} (+${fromPhone})\n• *Studio:* ${ctx.locationName}\n• *Service:* ${ctx.serviceName}\n• *When:* ${ctx.date} ${ctx.time} SAST\n• *Total:* R ${amount.toFixed(2)}`
          );

          await AuditService.recordLog({
            actor_email: `whatsapp:${fromPhone}`,
            actor_role: 'customer',
            action: 'whatsapp.booking_created',
            entity_type: 'booking',
            entity_id: booking.id,
            changes: { ctx, booking },
          }).catch(() => {});
        } else {
          await WhatsAppService.sendTextMessage(
            fromPhone,
            `⚠️ Couldn't lock in that slot: ${bookingResult.error || 'Please pick another time.'}`
          );
          await sendBranchPicker(fromPhone, 'Pick Another Slot');
        }
        return NextResponse.json({ status: 'booking_confirmed' }, { status: 200 });
      }

      // --- Ownership-Verified Cancel ---
      if (actionId.startsWith('btn_cancel_')) {
        const bookingId = actionId.replace('btn_cancel_', '');
        const admin = getSupabaseAdminClient();
        const { data: booking } = await admin
          .from('bookings')
          .select('id, customer_id, notes')
          .eq('id', bookingId)
          .maybeSingle();

        const isOwner =
          booking &&
          ((effectiveProfileId && booking.customer_id === effectiveProfileId) ||
            (booking.notes || '').includes(fromPhone));

        if (!isOwner) {
          await WhatsAppService.sendTextMessage(
            fromPhone,
            `⚠️ We couldn't verify ownership of booking \`${bookingId.slice(0, 8)}\` from this WhatsApp number. Please tap *Talk with Curtis* for help.`
          );
          return NextResponse.json({ status: 'cancel_unauthorized' }, { status: 200 });
        }

        const cancelResult = await BarbershopService.cancelBooking(bookingId, booking.customer_id, true);
        if (cancelResult.success) {
          await WhatsAppService.sendInteractiveButtons(
            fromPhone,
            `✅ *APPOINTMENT CANCELLED*\n\nBooking \`${bookingId.slice(0, 8)}\` has been cancelled and the chair slot released.`,
            [
              { id: 'menu_book', title: '✂️ Book New Cut' },
              { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
            ],
            'Cancelled'
          );
          await alertCurtis(
            fromPhone,
            senderName,
            `⚠️ *CHAIR SLOT CANCELLED VIA WHATSAPP*\n\n• *Client:* ${senderName} (+${fromPhone})\n• *Ref:* \`${bookingId.slice(0, 8)}\``
          );
          await AuditService.recordLog({
            actor_email: `whatsapp:${fromPhone}`,
            actor_role: 'customer',
            action: 'whatsapp.appointment_cancelled',
            entity_type: 'booking',
            entity_id: bookingId,
            changes: { senderName, fromPhone },
          }).catch(() => {});
        } else {
          await WhatsAppService.sendTextMessage(
            fromPhone,
            `⚠️ Could not cancel booking \`${bookingId.slice(0, 8)}\`: ${cancelResult.error || 'Please talk to Curtis'}.`
          );
        }
        return NextResponse.json({ status: 'cancel_processed' }, { status: 200 });
      }

      if (actionId.startsWith('btn_reschedule_')) {
        await launchBookingExperience(fromPhone, 'Pick New Slot');
        return NextResponse.json({ status: 'reschedule_started' }, { status: 200 });
      }
    }

    // =========================================================================
    // CASE 2: Completed WhatsApp Flow Submission (interactive.nfm_reply)
    // =========================================================================
    if (messageType === 'interactive' && message.interactive?.type === 'nfm_reply') {
      let parsed: Record<string, any> = {};
      try {
        parsed = JSON.parse(message.interactive.nfm_reply?.response_json || '{}');
      } catch {
        parsed = {};
      }
      await AuditService.recordLog({
        actor_email: `whatsapp:${fromPhone}`,
        actor_role: 'customer',
        action: 'whatsapp.flow_nfm_completed',
        entity_type: 'whatsapp_conversation',
        entity_id: fromPhone,
        changes: { parsed },
      }).catch(() => {});

      // Note: flow-endpoint already sends the booking confirmation + PayFast link for status === 'booked'.
      if (parsed.status !== 'booked') {
        await WhatsAppService.sendMainMenu(fromPhone, senderName);
      }
      return NextResponse.json({ status: 'nfm_handled' }, { status: 200 });
    }

    // =========================================================================
    // CASE 3: Stateful & Keyword Text Message Routing
    // =========================================================================
    if (messageType === 'text') {
      const rawText = (message.text?.body || '').trim();
      const lower = rawText.toLowerCase();

      // Universal reset / menu command
      if (/^(menu|reset|cancel|stop|exit|hi|hello|hey|yo|sup|howzit|good morning|good afternoon|good evening)[!.\s]*$/i.test(rawText)) {
        await WhatsAppSessionService.resetSession(fromPhone, effectiveProfileId);
        await WhatsAppService.sendMainMenu(fromPhone, profile?.full_name || senderName);
        return NextResponse.json({ status: 'menu_sent' }, { status: 200 });
      }

      // --- Stateful Account Linking Step 1: Receive Email Address -> Send Email OTP ---
      if (session.state === 'auth_awaiting_email') {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(rawText)) {
          await WhatsAppService.sendTextMessage(
            fromPhone,
            `Please reply with a valid email address (for example: \`name@gmail.com\`), or reply *menu* to cancel.`
          );
          return NextResponse.json({ status: 'invalid_email_retry' }, { status: 200 });
        }

        const email = rawText.toLowerCase();
        const sendRes = await VerificationService.sendEmailOtp(email, effectiveProfileId);
        if (!sendRes.success) {
          await WhatsAppService.sendTextMessage(
            fromPhone,
            `⚠️ ${sendRes.error || 'Could not send verification email right now.'} Please try again in a minute or reply *menu*.`
          );
          return NextResponse.json({ status: 'email_otp_failed' }, { status: 200 });
        }

        await WhatsAppSessionService.updateSession(fromPhone, {
          state: 'auth_awaiting_email_code',
          context: { ...session.context, pendingEmail: email, pendingName: senderName },
        });

        await WhatsAppService.sendTextMessage(
          fromPhone,
          `📧 We emailed a *6-digit code* to *${email}*.\n\nReply right here with that 6-digit code to verify your email and link it to WhatsApp (+${fromPhone}).\n\n_Expires in 10 minutes._`
        );
        return NextResponse.json({ status: 'email_otp_sent' }, { status: 200 });
      }

      // --- Stateful Account Linking Step 2: Verify 6-Digit Email OTP ---
      if (session.state === 'auth_awaiting_email_code') {
        const pendingEmail = session.context?.pendingEmail;
        if (!pendingEmail) {
          await WhatsAppSessionService.resetSession(fromPhone, effectiveProfileId);
          await WhatsAppService.sendMainMenu(fromPhone, senderName);
          return NextResponse.json({ status: 'auth_session_missing' }, { status: 200 });
        }

        const otpCheck = await VerificationService.verifyOtp('email', pendingEmail, rawText);
        if (!otpCheck.valid) {
          await WhatsAppService.sendTextMessage(
            fromPhone,
            `❌ ${otpCheck.error || 'Invalid code.'}\n\nPlease reply with the 6-digit code sent to *${pendingEmail}*, or reply *menu* to cancel.`
          );
          return NextResponse.json({ status: 'email_otp_invalid' }, { status: 200 });
        }

        const linked = await VerificationService.linkVerifiedWhatsAppToEmail(
          fromPhone,
          pendingEmail,
          session.context?.pendingName || senderName
        );

        await WhatsAppSessionService.resetSession(fromPhone, linked.profile?.id || effectiveProfileId);

        if (!linked.success) {
          await WhatsAppService.sendTextMessage(
            fromPhone,
            `⚠️ Email verified, but account linking hit an error: ${linked.error}. Please message Curtis.`
          );
          return NextResponse.json({ status: 'account_link_failed' }, { status: 200 });
        }

        await WhatsAppService.sendInteractiveButtons(
          fromPhone,
          [
            `🎉 *ACCOUNT VERIFIED & LINKED!*`,
            ``,
            `• *Email:* ${pendingEmail} ✅ Verified`,
            `• *WhatsApp:* +${fromPhone} ✅ Verified`,
            ``,
            linked.isNewUser
              ? `Your new Dissafyt account is ready! Use *Forgot Password* on ${getCanonicalSiteUrl()}/auth/forgot-password anytime to set a web login password.`
              : `Welcome back! Your existing Dissafyt account is now linked for verified WhatsApp receipts & reminders.`,
          ].join('\n'),
          [
            { id: 'menu_book', title: '✂️ Book Haircut' },
            { id: 'menu_bookings', title: '📅 My Bookings' },
            { id: 'menu_pay', title: '💳 PayFast Link' },
          ],
          'Verified Member'
        );
        return NextResponse.json({ status: 'account_linked_verified' }, { status: 200 });
      }

      // Primary path: route freeform WhatsApp conversation through the Omnichannel Orchestrator (Groq / OpenAI-compatible)
      const hasLlmApiKey = Boolean(process.env.LLM_API_KEY);
      const hasGroqApiKey = Boolean(process.env.GROQ_API_KEY);
      const hasOpenAiKey = Boolean(process.env.OPENAI_API_KEY);
      if (hasLlmApiKey || hasGroqApiKey || hasOpenAiKey) {
        const orchRes = await OmnichannelOrchestrator.handle({
          tenantId: 'dissafyt',
          channel: 'whatsapp',
          fromAddress: fromPhone,
          senderName: profile?.full_name || senderName,
          text: rawText,
          entryContext,
          skipInboundLog: true,
          metadata: {
            ...(message.id ? { meta_message_id: message.id } : {}),
            ...(rawReferral ? { referral: rawReferral } : {}),
          },
        });

        if (orchRes.handled && orchRes.replyText) {
          await WhatsAppService.sendTextMessage(fromPhone, orchRes.replyText);
          return NextResponse.json(
            { status: 'orchestrator_replied', agent: orchRes.agent, escalated: Boolean(orchRes.escalated) },
            { status: 200 }
          );
        }

        if (orchRes.reason === 'human_handover') {
          const inboxLink = orchRes.conversationId
            ? `\n*Open Inbox:* https://admin.dissafyt.com/inbox?c=${orchRes.conversationId}`
            : '';
          await alertCurtis(
            fromPhone,
            senderName,
            `💬 *ACTIVE HANDOVER MESSAGE*\n\n*From:* ${senderName} (+${fromPhone})\n*Message:* "${rawText}"${inboxLink}\nWhatsApp: https://wa.me/${fromPhone}`
          );
          return NextResponse.json({ status: 'human_handover_forwarded' }, { status: 200 });
        }

        await AuditService.recordLog({
          actor_email: 'system@whatsapp.dissafyt.com',
          actor_role: 'system',
          action: 'whatsapp.orchestrator_fallback',
          entity_type: 'whatsapp_conversation',
          entity_id: fromPhone,
          changes: {
            reason: orchRes.reason,
            error: orchRes.error,
            agent: orchRes.agent,
            model: process.env.LLM_MODEL || null,
            hasBaseUrl: Boolean(process.env.LLM_BASE_URL),
            hasLlmApiKey,
            hasGroqApiKey,
          },
        }).catch(() => {});
        console.warn('[WhatsApp Webhook] Orchestrator fell back to deterministic routing:', orchRes.reason, orchRes.error);
      } else {
        await AuditService.recordLog({
          actor_email: 'system@whatsapp.dissafyt.com',
          actor_role: 'system',
          action: 'whatsapp.orchestrator_skipped',
          entity_type: 'whatsapp_conversation',
          entity_id: fromPhone,
          changes: {
            reason: 'missing_llm_api_key',
            hasLlmApiKey,
            hasGroqApiKey,
            hasOpenAiKey,
            hasBaseUrl: Boolean(process.env.LLM_BASE_URL),
            model: process.env.LLM_MODEL || null,
          },
        }).catch(() => {});
      }

      // Deterministic fallback keyword shortcuts (zero-token / offline resilience)
      if (lower.includes('book') || lower.includes('haircut') || lower.includes('fade') || lower.includes('cut')) {
        await launchBookingExperience(fromPhone);
        return NextResponse.json({ status: 'booking_launched' }, { status: 200 });
      }

      if (lower.includes('account') || lower.includes('sign up') || lower.includes('signup') || lower.includes('register') || lower.includes('login') || lower.includes('verify')) {
        await handleAccountMenu(fromPhone, senderName, profile);
        return NextResponse.json({ status: 'account_menu_sent' }, { status: 200 });
      }

      if (lower.includes('support') || lower.includes('help') || lower.includes('reschedule') || lower.includes('my booking') || lower.includes('status')) {
        await handleBookingsLookup(fromPhone, senderName, effectiveProfileId);
        return NextResponse.json({ status: 'bookings_sent' }, { status: 200 });
      }

      if (lower.includes('pay') || lower.includes('payfast') || lower.includes('link')) {
        await handlePayMenu(fromPhone, senderName, effectiveProfileId);
        return NextResponse.json({ status: 'pay_menu_sent' }, { status: 200 });
      }

      if (lower.includes('location') || lower.includes('address') || lower.includes('where') || lower.includes('hours') || lower.includes('open')) {
        await sendStudiosInfo(fromPhone);
        return NextResponse.json({ status: 'studios_info_sent' }, { status: 200 });
      }

      if (lower.includes('review') || lower.includes('feedback') || lower.includes('rate')) {
        await WhatsAppService.sendPostHaircutReviewPrompt(fromPhone, senderName);
        return NextResponse.json({ status: 'review_prompt_sent' }, { status: 200 });
      }

      // Forward substantive unmatched inquiry straight to Curtis
      if (rawText.length > 0) {
        await alertCurtis(
          fromPhone,
          senderName,
          `📩 *INBOUND WHATSAPP MESSAGE*\n\n*From:* ${senderName} (+${fromPhone})\n*Message:* "${rawText}"\n\nReply directly: https://wa.me/${fromPhone}`
        );
      }

      await WhatsAppService.sendMainMenu(fromPhone, profile?.full_name || senderName);
      return NextResponse.json({ status: 'menu_sent' }, { status: 200 });
    }

    // =========================================================================
    // CASE 4: Quick-Reply Buttons from Meta v23.0 Utility Templates
    // =========================================================================
    if (messageType === 'button') {
      const btnText = (message.button?.text || message.button?.payload || '').toLowerCase();
      if (btnText.includes('book')) {
        await launchBookingExperience(fromPhone);
        return NextResponse.json({ status: 'template_book_sent' }, { status: 200 });
      }
      if (btnText.includes('talk') || btnText.includes('curtis') || btnText.includes('help') || btnText.includes('support')) {
        await alertCurtis(
          fromPhone,
          senderName,
          `📲 *TEMPLATE SUPPORT REQUEST*\n\nClient: *${senderName}* (+${fromPhone})\nClicked: "${message.button?.text || message.button?.payload}"\nReply: https://wa.me/${fromPhone}`
        );
      }
      await WhatsAppService.sendMainMenu(fromPhone, profile?.full_name || senderName);
      return NextResponse.json({ status: 'template_button_processed' }, { status: 200 });
    }

    // =========================================================================
    // CASE 3B: WhatsApp Shared Location Pin -> Live Mobile House-Call Quote!
    // =========================================================================
    if (messageType === 'location' && message.location) {
      const lat = Number(message.location.latitude);
      const lng = Number(message.location.longitude);
      const locLabel = message.location.address || message.location.name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

      const services = (await BarbershopService.listServices()).filter((s) => s.is_active && !s.is_subscription);
      const defaultService = services.sort((a, b) => Number(a.price) - Number(b.price))[0];

      if (defaultService && Number.isFinite(lat) && Number.isFinite(lng)) {
        const est = await HouseCallService.estimateHouseCall({
          clientLat: lat,
          clientLng: lng,
          serviceId: defaultService.id,
        });

        const siteUrl = getCanonicalSiteUrl();
        if (est.available && est.quote) {
          const q = est.quote;
          await WhatsAppService.sendTextMessage(
            fromPhone,
            [
              `📍 *MOBILE BARBER QUOTE NEAR YOU*`,
              ``,
              `• *Pin:* ${locLabel}`,
              `• *Nearest Barber:* ${q.matchedBarber.displayName} (${q.matchedBarber.ratingAvg.toFixed(1)}★)`,
              `• *ETA:* ~${q.etaMinutes} min (${q.distanceKm} km)`,
              ``,
              `• *${q.serviceName}:* R ${q.servicePrice.toFixed(2)}`,
              `• *Travel Fee (R${q.travelBaseFee.toFixed(0)} + ${q.distanceKm}km × R${q.travelRatePerKm.toFixed(0)}):* R ${q.travelFee.toFixed(2)}`,
              `• *Platform Fee (${q.platformFeePct}%):* R ${q.platformFee.toFixed(2)}`,
              `• *Estimated Total:* *R ${q.totalAmount.toFixed(2)}*`,
              ``,
              `Tap below to confirm & dispatch (4-digit Arrival PIN included):`,
              `${siteUrl}/house-call`,
            ].join('\n')
          );
          return NextResponse.json({ status: 'hc_location_quoted' }, { status: 200 });
        }

        await WhatsAppService.sendTextMessage(
          fromPhone,
          `😕 No mobile barbers are currently online within range of *${locLabel}*. Tap *Open Menu* to book a chair at our nearest studio!`
        );
        await WhatsAppService.sendMainMenu(fromPhone, profile?.full_name || senderName);
        return NextResponse.json({ status: 'hc_no_barber_in_range' }, { status: 200 });
      }
    }

    // Fallback for media/voice/image/document messages
    await alertCurtis(
      fromPhone,
      senderName,
      `📎 *INBOUND WHATSAPP (${messageType.toUpperCase()})*\n\n*From:* ${senderName} (+${fromPhone})\n\nOpen thread to inspect & reply: https://wa.me/${fromPhone}`
    );
    await WhatsAppService.sendMainMenu(fromPhone, profile?.full_name || senderName);
    return NextResponse.json({ status: 'processed' }, { status: 200 });
  } catch (err: any) {
    console.error('WhatsApp Webhook handler error:', err);
    return NextResponse.json({ error: err.message || 'Internal webhook error' }, { status: 500 });
  }
}
