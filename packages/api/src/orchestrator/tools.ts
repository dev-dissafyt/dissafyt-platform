import { getSupabaseAdminClient } from '@dissafyt/database';
import { BarbershopService } from '../barbershop/barbershop-service';
import { FounderPassService } from '../barbershop/founder-pass-service';
import { HouseCallService } from '../dispatch/house-call-service';
import { VerificationService, VerificationProfileSummary } from '../whatsapp/verification-service';
import { WhatsAppService } from '../whatsapp/whatsapp-service';
import { GUEST_USER_ID } from '../commerce/order-service';
import { getCanonicalSiteUrl } from '../config/domains.config';
import { ChatToolSchema, OrchestratorChannel, OrchestratorTenant, SpecialistAgent } from './types';

export interface ToolExecutionContext {
  tenant: OrchestratorTenant;
  conversationId: string;
  channel: OrchestratorChannel;
  fromAddress: string;
  senderName: string;
  profile: VerificationProfileSummary | null;
  onEscalate: () => Promise<void>;
  onProfileLinked: (profile: VerificationProfileSummary) => void;
}

const BOOKING_TOOLS: ChatToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'list_locations_and_services',
      description: 'Lists active studio branches, addresses, hours, and live branch-specific service prices & durations.',
      parameters: {
        type: 'object',
        properties: {
          location_id: { type: 'string', description: 'Optional location ID to view that branch pricing.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_available_slots',
      description: 'Checks real open barbershop slots for a date (YYYY-MM-DD), service_id, and location_id.',
      parameters: {
        type: 'object',
        properties: {
          location_id: { type: 'string' },
          service_id: { type: 'string' },
          date: { type: 'string', description: 'YYYY-MM-DD in South Africa Standard Time' },
        },
        required: ['location_id', 'service_id', 'date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_booking',
      description: 'Creates a real barbershop appointment and returns the booking ref, total with platform fee, and PayFast link.',
      parameters: {
        type: 'object',
        properties: {
          location_id: { type: 'string' },
          service_id: { type: 'string' },
          start_time: { type: 'string', description: 'ISO 8601 timestamp from get_available_slots' },
          staff_id: { type: 'string', description: 'Optional staff ID from get_available_slots' },
        },
        required: ['location_id', 'service_id', 'start_time'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'quote_house_call',
      description: 'Quotes a mobile house-call barber including live distance, ETA, explicit travel fee, and 5% platform fee.',
      parameters: {
        type: 'object',
        properties: {
          service_id: { type: 'string' },
          lat: { type: 'number' },
          lng: { type: 'number' },
        },
        required: ['service_id', 'lat', 'lng'],
      },
    },
  },
];

const COMMERCE_TOOLS: ChatToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'get_annual_pass_info',
      description: 'Gets live Annual Cut Pass 12/24 pricing, clothing discount perk, and the caller remaining discounted pieces if linked.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_my_orders',
      description: 'Looks up recent streetwear orders for the verified/linked customer.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_payfast_link',
      description: 'Generates a secure PayFast Pay-Me link for a booking or custom ZAR amount.',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'number' },
          item_name: { type: 'string' },
          booking_id: { type: 'string' },
        },
        required: ['amount', 'item_name'],
      },
    },
  },
];

const ACCOUNT_TOOLS: ChatToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'get_account_status',
      description: 'Returns whether the caller has a linked Dissafyt profile and whether email & WhatsApp are verified.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_email_verification_code',
      description: 'Sends a 6-digit OTP verification code to an email address via Resend.',
      parameters: {
        type: 'object',
        properties: { email: { type: 'string' } },
        required: ['email'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'verify_email_and_link',
      description: 'Verifies a 6-digit email OTP code and links/verifies the caller WhatsApp phone & email.',
      parameters: {
        type: 'object',
        properties: {
          email: { type: 'string' },
          code: { type: 'string' },
        },
        required: ['email', 'code'],
      },
    },
  },
];

const SUPPORT_TOOLS: ChatToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'get_studio_info',
      description: 'Returns all active studio branches, addresses, phone numbers, operating hours, and Google Maps links.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_my_upcoming_bookings',
      description: 'Returns upcoming non-cancelled bookings linked to the caller profile or phone number.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'escalate_to_human',
      description: 'Hands the conversation off to Curtis (human concierge) with a short summary and pauses AI auto-replies.',
      parameters: {
        type: 'object',
        properties: { summary: { type: 'string' } },
        required: ['summary'],
      },
    },
  },
];

export function getToolsForAgent(agent: SpecialistAgent): ChatToolSchema[] {
  switch (agent) {
    case 'booking':
      return BOOKING_TOOLS;
    case 'commerce':
      return COMMERCE_TOOLS;
    case 'account':
      return ACCOUNT_TOOLS;
    default:
      return SUPPORT_TOOLS;
  }
}

export async function executeTool(
  name: string,
  rawArgs: Record<string, any>,
  ctx: ToolExecutionContext
): Promise<{ ok: boolean; data: any }> {
  try {
    if (name === 'list_locations_and_services' || name === 'get_studio_info') {
      const locations = (await BarbershopService.listLocations()).filter((l) => l.is_active !== false);
      const selectedLocId = rawArgs.location_id || locations[0]?.id;
      const services = name === 'list_locations_and_services'
        ? (await BarbershopService.listServices(selectedLocId))
            .filter((s) => s.is_active && !s.is_subscription)
            .map((s) => ({
              id: s.id,
              name: s.name,
              price: Number(s.price),
              duration_minutes: s.duration_minutes,
            }))
        : undefined;

      return {
        ok: true,
        data: {
          locations: locations.map((l) => ({
            id: l.id,
            name: l.name,
            address: l.address,
            city: l.city,
            phone: l.phone,
            hours: l.operating_hours_display,
            admin_fee_pct: Number((l as any).admin_fee_pct ?? 5),
            maps_url: l.google_maps_url,
          })),
          ...(services ? { services_for_location_id: selectedLocId, services } : {}),
          house_call_url: `${getCanonicalSiteUrl()}/house-call`,
        },
      };
    }

    if (name === 'get_available_slots') {
      const res = await BarbershopService.getAvailableSlots({
        locationId: rawArgs.location_id,
        serviceId: rawArgs.service_id,
        date: rawArgs.date,
      });
      return {
        ok: !res.error,
        data: {
          date: rawArgs.date,
          slots: (res.slots || []).slice(0, 12).map((sl) => ({
            time: sl.time,
            start_time: sl.startTime,
            staff: sl.availableStaff?.[0] || null,
          })),
          error: res.error || null,
        },
      };
    }

    if (name === 'create_booking') {
      const bookingRes = await BarbershopService.createBooking({
        customer_id: ctx.profile?.id || GUEST_USER_ID,
        location_id: rawArgs.location_id,
        service_id: rawArgs.service_id,
        start_time: rawArgs.start_time,
        staff_id: rawArgs.staff_id || null,
        notes: `Booked via ${ctx.channel} AI Concierge (${ctx.fromAddress})`,
        payment_choice: 'payfast',
      });
      if (!bookingRes.success || !bookingRes.booking) {
        return { ok: false, data: { error: bookingRes.error || 'Could not create booking.' } };
      }
      const b = bookingRes.booking as any;
      const amount = Number(b.total_amount || 0);
      const payUrl = WhatsAppService.generatePayMeLink({
        bookingId: b.id,
        amount,
        itemName: 'Ace of Fyt Appointment',
        customerName: ctx.profile?.full_name || ctx.senderName,
        customerPhone: ctx.channel === 'whatsapp' || ctx.channel === 'voice' ? ctx.fromAddress : ctx.profile?.phone || undefined,
      });
      return {
        ok: true,
        data: {
          booking_id: b.id,
          ref: b.id.slice(0, 8),
          start_time: b.start_time,
          total_amount: amount,
          payment_url: payUrl,
        },
      };
    }

    if (name === 'quote_house_call') {
      const est = await HouseCallService.estimateHouseCall({
        serviceId: rawArgs.service_id,
        clientLat: Number(rawArgs.lat),
        clientLng: Number(rawArgs.lng),
      });
      return { ok: est.available, data: est };
    }

    if (name === 'get_annual_pass_info') {
      const settings = await FounderPassService.getCampaignSettings();
      const perk = ctx.profile
        ? await FounderPassService.getActiveAnnualPassDiscountPerk({
            userId: ctx.profile.id,
            email: ctx.profile.email,
          })
        : null;
      return {
        ok: true,
        data: {
          tier1: { cuts: settings.annual_tier1_cuts ?? 12, price: settings.annual_tier1_price ?? 1000 },
          tier2: { cuts: settings.annual_tier2_cuts ?? 24, price: settings.annual_tier2_price ?? 2000 },
          apparel_discount_pct: settings.annual_apparel_discount_pct ?? 10,
          apparel_discount_items: settings.annual_apparel_discount_items ?? 2,
          validity_months: settings.annual_validity_months ?? 12,
          url: getCanonicalSiteUrl(),
          caller_perk: perk,
        },
      };
    }

    if (name === 'get_my_orders') {
      if (!ctx.profile?.id) {
        return { ok: false, data: { error: 'Account not linked/verified yet. Ask the user to verify their email first.' } };
      }
      const admin = getSupabaseAdminClient();
      const { data: orders } = await admin
        .from('orders')
        .select('order_number, status, total, balance_due, created_at')
        .eq('user_id', ctx.profile.id)
        .order('created_at', { ascending: false })
        .limit(5);
      return { ok: true, data: { orders: orders || [] } };
    }

    if (name === 'create_payfast_link') {
      const payUrl = WhatsAppService.generatePayMeLink({
        bookingId: rawArgs.booking_id,
        amount: Number(rawArgs.amount),
        itemName: String(rawArgs.item_name || 'Dissafyt Payment'),
        customerName: ctx.profile?.full_name || ctx.senderName,
        customerPhone: ctx.channel === 'whatsapp' || ctx.channel === 'voice' ? ctx.fromAddress : undefined,
      });
      return { ok: true, data: { payment_url: payUrl, amount: Number(rawArgs.amount) } };
    }

    if (name === 'get_account_status') {
      if (!ctx.profile) {
        return {
          ok: true,
          data: {
            linked: false,
            message: 'No Dissafyt profile linked yet. Ask for their email to send a 6-digit verification code.',
          },
        };
      }
      return {
        ok: true,
        data: {
          linked: true,
          name: ctx.profile.full_name,
          email: ctx.profile.email,
          email_verified: Boolean(ctx.profile.email_verified_at),
          phone_verified: Boolean(ctx.profile.phone_verified_at),
        },
      };
    }

    if (name === 'send_email_verification_code') {
      const email = String(rawArgs.email || '').trim().toLowerCase();
      const res = await VerificationService.sendEmailOtp(email, ctx.profile?.id || null);
      return { ok: res.success, data: res };
    }

    if (name === 'verify_email_and_link') {
      const email = String(rawArgs.email || '').trim().toLowerCase();
      const code = String(rawArgs.code || '').trim();
      const check = await VerificationService.verifyOtp('email', email, code);
      if (!check.valid) return { ok: false, data: check };

      if (ctx.channel === 'whatsapp' || ctx.channel === 'voice') {
        const linked = await VerificationService.linkVerifiedWhatsAppToEmail(ctx.fromAddress, email, ctx.senderName);
        if (linked.profile) ctx.onProfileLinked(linked.profile);
        return { ok: linked.success, data: linked };
      }
      return { ok: true, data: { verified: true, email } };
    }

    if (name === 'get_my_upcoming_bookings') {
      const admin = getSupabaseAdminClient();
      let query = admin
        .from('bookings')
        .select('id, start_time, status, payment_status, total_amount, location_id, service:services(name), staff:staff(display_name)')
        .neq('status', 'cancelled')
        .gte('start_time', new Date().toISOString())
        .order('start_time', { ascending: true })
        .limit(3);

      if (ctx.profile?.id) {
        query = query.or(`customer_id.eq.${ctx.profile.id},notes.ilike.%${ctx.fromAddress}%`);
      } else {
        query = query.ilike('notes', `%${ctx.fromAddress}%`);
      }
      const { data } = await query;
      return { ok: true, data: { bookings: data || [] } };
    }

    if (name === 'escalate_to_human') {
      await ctx.onEscalate();
      const alertPhone = ctx.tenant.escalation_phone || process.env.HUMAN_WHATSAPP_NUMBER || '27818082570';
      if (alertPhone && alertPhone !== ctx.fromAddress) {
        const waLink = ctx.channel === 'whatsapp' || ctx.channel === 'voice' ? `\nReply: https://wa.me/${ctx.fromAddress}` : '';
        await WhatsAppService.sendTextMessage(
          alertPhone,
          `🚨 *${ctx.channel.toUpperCase()} HANDOVER (${ctx.tenant.brand_name})*\n\n*From:* ${ctx.senderName} (${ctx.fromAddress})\n*Summary:* ${rawArgs.summary}${waLink}`
        ).catch(() => {});
      }
      return { ok: true, data: { escalated: true } };
    }

    return { ok: false, data: { error: `Unknown tool: ${name}` } };
  } catch (err: any) {
    return { ok: false, data: { error: err?.message || 'Tool execution error' } };
  }
}
