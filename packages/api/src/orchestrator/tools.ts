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
  onEscalate: (reason?: string) => Promise<void>;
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
          location_id: { type: ['string', 'null'], description: 'Optional location ID to view that branch pricing. Omit or pass null for default branch.' },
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
          staff_id: { type: ['string', 'null'], description: 'Optional staff ID from get_available_slots. Omit or pass null for any available barber.' },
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

const ANNUAL_PASS_INFO_TOOL: ChatToolSchema = {
  type: 'function',
  function: {
    name: 'get_annual_pass_info',
    description: 'Gets live Annual Cut Pass 12/24 pricing, exact inclusions/exclusions, clothing discount perk, official purchase URL, and the caller remaining discounted pieces if linked.',
    parameters: { type: 'object', properties: {} },
  },
};

const LIST_PRODUCTS_TOOL: ChatToolSchema = {
  type: 'function',
  function: {
    name: 'list_products',
    description: 'Lists live active Dissafyt streetwear products with ZAR prices, available sizes/colors, pre-order deposit details, and direct /shop URLs.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: ['string', 'null'],
          description: 'Optional keyword filter (e.g. hoodie, crewneck, trackpants). Pass null to list all active drops.',
        },
      },
    },
  },
};

const COMMERCE_TOOLS: ChatToolSchema[] = [
  LIST_PRODUCTS_TOOL,
  ANNUAL_PASS_INFO_TOOL,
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
      description: 'Generates a secure PayFast Pay-Me link ONLY for an existing booking_id or order_id. Never use for Annual Cut Pass or new streetwear purchases without an ID.',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'number' },
          item_name: { type: 'string' },
          booking_id: { type: ['string', 'null'], description: 'Existing booking UUID.' },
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
  LIST_PRODUCTS_TOOL,
  ANNUAL_PASS_INFO_TOOL,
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

    if (name === 'list_products') {
      const admin = getSupabaseAdminClient();
      const q = String(rawArgs.query || '').trim().toLowerCase();
      const siteUrl = getCanonicalSiteUrl();

      const { data: products, error } = await admin
        .from('products')
        .select('id, name, slug, description, base_price, is_preorder, preorder_message, preorder_deposit_pct, preorder_target, batch_status, category:categories(name), variants:product_variants(size, color, stock_quantity, is_active)')
        .eq('is_active', true)
        .order('created_at', { ascending: false })
        .limit(20);

      if (error) {
        return { ok: false, data: { error: 'Could not load products right now.' } };
      }

      const filtered = (products || []).filter((p: any) => {
        if (!q) return true;
        const hay = [p.name, p.slug, p.description, p.category?.name].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(q);
      });

      const items = filtered.map((p: any) => {
        const activeVariants = (p.variants || []).filter((v: any) => v.is_active !== false);
        const sizes = Array.from(new Set(activeVariants.map((v: any) => v.size).filter(Boolean)));
        const colors = Array.from(new Set(activeVariants.map((v: any) => v.color).filter(Boolean)));
        const stockTotal = activeVariants.reduce((sum: number, v: any) => sum + Number(v.stock_quantity || 0), 0);
        const priceZar = Number(p.base_price || 0);
        const depositPct = Number(p.preorder_deposit_pct || 50);

        return {
          name: p.name,
          category: p.category?.name || 'Streetwear',
          price_zar: priceZar,
          url: `${siteUrl}/shop/${p.slug}`,
          sizes,
          colors,
          in_stock_qty: stockTotal,
          is_preorder: Boolean(p.is_preorder),
          ...(p.is_preorder
            ? {
                preorder_deposit_pct: depositPct,
                preorder_deposit_zar: Math.round((priceZar * depositPct) / 100),
                preorder_note: p.preorder_message || null,
                batch_status: p.batch_status || 'accumulating',
              }
            : {}),
        };
      });

      return {
        ok: true,
        data: {
          count: items.length,
          shop_url: `${siteUrl}/shop`,
          annual_pass_perk: 'Active Annual Cut Pass holders get 10% off their first 2 streetwear pieces automatically at checkout.',
          products: items,
        },
      };
    }

    if (name === 'get_annual_pass_info') {
      const settings = await FounderPassService.getCampaignSettings();
      const perk = ctx.profile
        ? await FounderPassService.getActiveAnnualPassDiscountPerk({
            userId: ctx.profile.id,
            email: ctx.profile.email,
          })
        : null;
      const tier1Cuts = settings.annual_tier1_cuts ?? 12;
      const tier1Price = settings.annual_tier1_price ?? 1000;
      const tier2Cuts = settings.annual_tier2_cuts ?? 24;
      const tier2Price = settings.annual_tier2_price ?? 2000;
      const discPct = settings.annual_apparel_discount_pct ?? 10;
      const discItems = settings.annual_apparel_discount_items ?? 2;
      const validityMonths = settings.annual_validity_months ?? 12;
      return {
        ok: true,
        data: {
          tier1: { cuts: tier1Cuts, price_zar: tier1Price },
          tier2: { cuts: tier2Cuts, price_zar: tier2Price },
          apparel_discount_pct: discPct,
          apparel_discount_items: discItems,
          validity_months: validityMonths,
          billing: 'once-off upfront',
          included: [
            `Set bundle of ${tier1Cuts} or ${tier2Cuts} studio haircuts valid for ${validityMonths} months`,
            `${discPct}% off your first ${discItems} streetwear pieces while the pass is active`,
          ],
          not_included: [
            'No custom-mix cut bundles',
            'Not redeemable as streetwear store credit or cash',
            'Does not waive mobile house-call travel fees',
          ],
          how_to_buy: `Share the official page link (${getCanonicalSiteUrl()}) so checkout creates the pass properly. Do NOT call create_payfast_link for an Annual Cut Pass.`,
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
      const itemLabel = String(rawArgs.item_name || 'Dissafyt Payment');
      const hasBookingId = Boolean(rawArgs.booking_id);
      if (!hasBookingId && /(pass|annual|founder|hoodie|shirt|garment|streetwear|order|drop)/i.test(itemLabel)) {
        return {
          ok: false,
          data: {
            error: 'Refused: do not generate a bare PayFast link for passes or apparel without an existing booking_id or order_id. Direct the customer to the official checkout page instead.',
            purchase_url: getCanonicalSiteUrl(),
          },
        };
      }
      const payUrl = WhatsAppService.generatePayMeLink({
        bookingId: rawArgs.booking_id,
        amount: Number(rawArgs.amount),
        itemName: itemLabel,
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
      const summary = String(rawArgs.summary || 'Customer requested human assistance').slice(0, 400);
      await ctx.onEscalate(summary);
      const alertPhone = ctx.tenant.escalation_phone || process.env.HUMAN_WHATSAPP_NUMBER || '27818082570';
      if (alertPhone && alertPhone !== ctx.fromAddress) {
        const inboxLink = `https://admin.dissafyt.com/inbox?c=${ctx.conversationId}`;
        const waLink = ctx.channel === 'whatsapp' || ctx.channel === 'voice' ? `\nWhatsApp: https://wa.me/${ctx.fromAddress}` : '';
        await WhatsAppService.sendTextMessage(
          alertPhone,
          `🚨 *${ctx.channel.toUpperCase()} HANDOVER (${ctx.tenant.brand_name})*\n\n*From:* ${ctx.senderName} (${ctx.fromAddress})\n*Summary:* ${summary}\n*Open Inbox:* ${inboxLink}${waLink}`
        ).catch(() => {});
      }
      return { ok: true, data: { escalated: true, inbox_url: `https://admin.dissafyt.com/inbox?c=${ctx.conversationId}` } };
    }

    return { ok: false, data: { error: `Unknown tool: ${name}` } };
  } catch (err: any) {
    return { ok: false, data: { error: err?.message || 'Tool execution error' } };
  }
}
