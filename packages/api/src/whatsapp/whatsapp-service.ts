import { getSupabaseAdminClient } from '@dissafyt/database';
import { AuditService } from '../audit/audit-service';
import { getCanonicalSiteUrl } from '../config/domains.config';
import { WhatsAppSessionService } from './session-service';

export const WHATSAPP_FLOW_ID = process.env.WHATSAPP_FLOW_ID || '';
export const WHATSAPP_FLOW_PUBLISHED = process.env.WHATSAPP_FLOW_PUBLISHED === 'true';
export const WHATSAPP_SIGNUP_FLOW_ID = process.env.WHATSAPP_SIGNUP_FLOW_ID || WHATSAPP_FLOW_ID;
export const WHATSAPP_FEEDBACK_FLOW_ID = process.env.WHATSAPP_FEEDBACK_FLOW_ID || WHATSAPP_FLOW_ID;
export const WHATSAPP_SUPPORT_FLOW_ID = process.env.WHATSAPP_SUPPORT_FLOW_ID || WHATSAPP_FLOW_ID;
export const WHATSAPP_API_VERSION = process.env.WHATSAPP_API_VERSION || 'v23.0';
export const DEFAULT_VERIFY_TOKEN = 'dissafyt_whatsapp_verify_2026';

export interface WhatsAppSendResult {
  success: boolean;
  messageId?: string;
  error?: string;
  errorCode?: number;
}

/**
 * Typed parameter & component definitions aligned with Meta OpenAPI business-messaging-api_v23.0.yaml
 */
export type WhatsAppTemplateParameter =
  | { type: 'text'; text: string }
  | { type: 'currency'; currency: { fallback_value: string; code: string; amount_1000: number } }
  | { type: 'date_time'; date_time: { fallback_value: string } };

export interface WhatsAppTemplateComponent {
  type: 'header' | 'body' | 'button';
  sub_type?: 'quick_reply' | 'url' | 'copy_code';
  index?: string;
  parameters: WhatsAppTemplateParameter[];
}

export interface WhatsAppStatusEvent {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  timestamp: string;
  recipient_id: string;
  conversation?: { id: string; origin?: { type: string }; expiration_timestamp?: string };
  errors?: Array<{ code: number; title: string; message?: string; error_data?: { details?: string } }>;
}

export class WhatsAppService {
  private static get phoneNumberId(): string {
    return process.env.WHATSAPP_PHONE_NUMBER_ID || '';
  }

  private static get wabaId(): string {
    return process.env.WHATSAPP_WABA_ID || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '';
  }

  private static get accessToken(): string {
    return process.env.WHATSAPP_ACCESS_TOKEN || process.env.FB_PAGE_ACCESS_TOKEN || '';
  }

  private static get baseUrl(): string {
    const id = this.phoneNumberId;
    return `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${id}/messages`;
  }

  /**
   * Cleans and formats phone numbers to international E.164 without leading plus (e.g. 27821234567).
   */
  static formatPhoneNumber(phone: string): string {
    let clean = phone.replace(/[^0-9]/g, '');
    // If local South African number starting with 0, convert to 27
    if (clean.startsWith('0') && clean.length === 10) {
      clean = `27${clean.slice(1)}`;
    }
    return clean;
  }

  /**
   * Internal wrapper to POST to Meta WhatsApp Graph API (v23.0).
   */
  private static async sendGraphPayload(payload: any): Promise<WhatsAppSendResult> {
    const token = this.accessToken;
    const url = this.baseUrl;

    if (!token || !this.phoneNumberId) {
      console.warn('WhatsApp API credentials missing (WHATSAPP_PHONE_NUMBER_ID or WHATSAPP_ACCESS_TOKEN)');
      return { success: false, error: 'WhatsApp credentials not configured on server' };
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      const targetPhone = payload?.to || '';
      const msgType = payload?.type || 'unknown';
      const bodyPreview =
        payload?.text?.body ||
        payload?.interactive?.body?.text ||
        (payload?.template?.name ? `template:${payload.template.name}` : msgType);

      if (!res.ok || data.error) {
        const errorCode = typeof data.error?.code === 'number' ? data.error.code : undefined;
        const errorMsg = data.error?.message || `WhatsApp API error (${res.status})`;
        console.error('Meta WhatsApp API error response:', data);

        if (targetPhone && msgType !== 'read_receipt') {
          WhatsAppSessionService.logMessage({
            phone: targetPhone,
            direction: 'outbound',
            message_type: msgType,
            body: bodyPreview,
            status: 'failed',
            error_code: errorCode ?? res.status,
            error_message: errorMsg,
          }).catch(() => {});

          AuditService.recordLog({
            actor_id: null,
            actor_email: 'system@whatsapp.dissafyt.com',
            actor_role: 'system',
            action: 'whatsapp.api_send_error',
            entity_type: 'whatsapp_conversation',
            entity_id: targetPhone,
            entity_name: msgType,
            changes: {
              http_status: res.status,
              error_code: errorCode,
              error_message: errorMsg,
              error_subcode: data.error?.error_subcode,
            },
          }).catch(() => {});
        }

        return {
          success: false,
          errorCode,
          error: errorMsg,
        };
      }

      const messageId = data.messages?.[0]?.id;
      if (targetPhone && messageId && payload?.status !== 'read') {
        WhatsAppSessionService.logMessage({
          phone: targetPhone,
          direction: 'outbound',
          meta_message_id: messageId,
          message_type: msgType,
          body: bodyPreview,
          status: 'sent',
        }).catch(() => {});
      }

      return { success: true, messageId };
    } catch (err: any) {
      console.error('Meta WhatsApp API fetch error:', err);
      return { success: false, error: err.message || 'Network error calling WhatsApp API' };
    }
  }

  /**
   * Marks an inbound message as read in WhatsApp Cloud API (v23.0).
   */
  static async markMessageAsRead(messageId: string): Promise<WhatsAppSendResult> {
    if (!messageId) return { success: false, error: 'Message ID required' };
    return this.sendGraphPayload({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
    });
  }

  /**
   * Sends a pre-approved Meta Message Template (works outside the 24-hour customer session window).
   */
  static async sendTemplateMessage(
    to: string,
    templateName: string,
    languageCode = 'en',
    components: WhatsAppTemplateComponent[] = []
  ): Promise<WhatsAppSendResult> {
    const formattedTo = this.formatPhoneNumber(to);
    return this.sendGraphPayload({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'template',
      template: {
        name: templateName,
        language: { code: languageCode },
        ...(components.length > 0 ? { components } : {}),
      },
    });
  }

  /**
   * Sends an approved template when configured (bypassing 24h session limit),
   * or falls back cleanly to a rich interactive/text session message.
   */
  private static async sendWithTemplateFallback(
    to: string,
    templateName: string | undefined,
    bodyParams: string[],
    fallbackFn: () => Promise<WhatsAppSendResult>,
    urlButtonSuffix?: string
  ): Promise<WhatsAppSendResult> {
    const cleanTemplate = templateName?.trim();
    if (cleanTemplate) {
      const components: WhatsAppTemplateComponent[] = [];
      if (bodyParams.length > 0) {
        components.push({
          type: 'body',
          parameters: bodyParams.map((val) => ({ type: 'text', text: String(val).slice(0, 1024) })),
        });
      }
      if (urlButtonSuffix) {
        components.push({
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: urlButtonSuffix }],
        });
      }

      const tplRes = await this.sendTemplateMessage(to, cleanTemplate, 'en', components);
      if (tplRes.success) return tplRes;
      console.warn(
        `[WhatsAppService] Template "${cleanTemplate}" failed (${tplRes.error}). Falling back to session message.`
      );
    }

    const sessionRes = await fallbackFn();
    if (!sessionRes.success && sessionRes.errorCode === 131047) {
      console.warn(
        `[WhatsAppService] Meta #131047 (24h window closed for ${to}). Approve & set a WhatsApp Utility template env var to deliver proactively outside 24h.`
      );
    }
    return sessionRes;
  }

  /**
   * Configures Ice Breakers and Slash Commands on the WhatsApp Business number (v23.0 conversational_automation).
   */
  static async configureConversationalAutomation(
    prompts: string[],
    commands: { command_name: string; command_description: string }[],
    enableWelcomeMessage = true
  ): Promise<{ success: boolean; error?: string }> {
    const token = this.accessToken;
    if (!token || !this.phoneNumberId) {
      return { success: false, error: 'WhatsApp credentials not configured on server' };
    }

    try {
      const res = await fetch(
        `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${this.phoneNumberId}/conversational_automation`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            enable_welcome_message: enableWelcomeMessage,
            prompts: prompts.slice(0, 4).map((p) => p.slice(0, 80)),
            commands: commands.slice(0, 30).map((c) => ({
              command_name: c.command_name.slice(0, 32),
              command_description: c.command_description.slice(0, 256),
            })),
          }),
        }
      );
      const data = await res.json();
      if (!res.ok || data.error) {
        return { success: false, error: data.error?.message || `HTTP ${res.status}` };
      }
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || 'Network error configuring automation' };
    }
  }

  /**
   * Lists approved and pending Message Templates from the WABA (v23.0).
   */
  static async listMessageTemplates(): Promise<{ success: boolean; templates?: any[]; error?: string }> {
    const token = this.accessToken;
    if (!token || !this.wabaId) {
      return { success: false, error: 'WHATSAPP_WABA_ID or WHATSAPP_ACCESS_TOKEN missing' };
    }
    try {
      const res = await fetch(
        `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${this.wabaId}/message_templates?limit=50`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json();
      if (!res.ok || data.error) {
        return { success: false, error: data.error?.message || `HTTP ${res.status}` };
      }
      return { success: true, templates: data.data || [] };
    } catch (err: any) {
      return { success: false, error: err.message || 'Network error listing templates' };
    }
  }

  /**
   * Sends a plain text WhatsApp message.
   */
  static async sendTextMessage(to: string, text: string): Promise<WhatsAppSendResult> {
    const formattedTo = this.formatPhoneNumber(to);
    return this.sendGraphPayload({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'text',
      text: { body: text },
    });
  }

  /**
   * Sends an interactive message with up to 3 Quick Reply buttons.
   */
  static async sendInteractiveButtons(
    to: string,
    bodyText: string,
    buttons: { id: string; title: string }[],
    headerText?: string,
    footerText = 'Dissafyt Platform • Cape Town'
  ): Promise<WhatsAppSendResult> {
    const formattedTo = this.formatPhoneNumber(to);
    const actionButtons = buttons.slice(0, 3).map((b) => ({
      type: 'reply',
      reply: {
        id: b.id,
        title: b.title.slice(0, 20), // Meta limit: 20 chars
      },
    }));

    const interactivePayload: any = {
      type: 'button',
      body: { text: bodyText },
      action: { buttons: actionButtons },
    };

    if (headerText) {
      interactivePayload.header = { type: 'text', text: headerText };
    }
    if (footerText) {
      interactivePayload.footer = { text: footerText };
    }

    return this.sendGraphPayload({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'interactive',
      interactive: interactivePayload,
    });
  }

  /**
   * Sends an interactive List Menu with multiple sections and options.
   */
  static async sendInteractiveList(
    to: string,
    bodyText: string,
    buttonLabel: string,
    sections: {
      title: string;
      rows: { id: string; title: string; description?: string }[];
    }[],
    headerText?: string,
    footerText = 'Dissafyt Concierge • Cape Town'
  ): Promise<WhatsAppSendResult> {
    const formattedTo = this.formatPhoneNumber(to);
    const interactivePayload: any = {
      type: 'list',
      body: { text: bodyText },
      action: {
        button: buttonLabel.slice(0, 20),
        sections: sections.map((s) => ({
          title: s.title.slice(0, 24),
          rows: s.rows.slice(0, 10).map((r) => ({
            id: r.id,
            title: r.title.slice(0, 24),
            description: r.description ? r.description.slice(0, 72) : undefined,
          })),
        })),
      },
    };

    if (headerText) {
      interactivePayload.header = { type: 'text', text: headerText };
    }
    if (footerText) {
      interactivePayload.footer = { text: footerText };
    }

    return this.sendGraphPayload({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'interactive',
      interactive: interactivePayload,
    });
  }

  /**
   * Sends the live single-screen WhatsApp Booking Calendar Flow (data_api_version 3.0).
   */
  static async sendBookingFlowMessage(
    to: string,
    flowId = WHATSAPP_FLOW_ID,
    flowCta = 'Open Booking Calendar'
  ): Promise<WhatsAppSendResult> {
    const formattedTo = this.formatPhoneNumber(to);
    const flowToken = `bk_${formattedTo}_${Date.now()}`;

    return this.sendGraphPayload({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'interactive',
      interactive: {
        type: 'flow',
        header: {
          type: 'text',
          text: 'Ace of Fyt Barbershop',
        },
        body: {
          text: 'Tap below to pick your branch, service, calendar date, and live time slot — all on one screen right inside WhatsApp.',
        },
        footer: {
          text: 'Dissafyt Platform • Cape Town',
        },
        action: {
          name: 'flow',
          parameters: {
            flow_message_version: '3',
            flow_token: flowToken,
            flow_id: flowId,
            flow_cta: flowCta,
            flow_action: 'data_exchange',
          },
        },
      },
    });
  }

  /**
   * Sends the native WhatsApp Sign-Up / Login Flow.
   */
  static async sendSignUpFlowMessage(
    to: string,
    flowId = WHATSAPP_SIGNUP_FLOW_ID,
    flowCta = 'Sign In / Join',
    screen = 'SIGN_IN'
  ): Promise<WhatsAppSendResult> {
    const formattedTo = this.formatPhoneNumber(to);
    const flowToken = `auth_${Date.now()}_${formattedTo.slice(-4)}`;

    return this.sendGraphPayload({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'interactive',
      interactive: {
        type: 'flow',
        header: {
          type: 'text',
          text: 'Dissafyt Membership',
        },
        body: {
          text: 'Sign in to your Dissafyt account or register as a new client to unlock VIP barber scheduling and grooming perks.',
        },
        footer: {
          text: 'Dissafyt Platform • Cape Town',
        },
        action: {
          name: 'flow',
          parameters: {
            flow_message_version: '3',
            flow_token: flowToken,
            flow_id: flowId,
            flow_cta: flowCta,
            flow_action: 'navigate',
            flow_action_payload: {
              screen,
            },
          },
        },
      },
    });
  }

  /**
   * Sends the native WhatsApp Feedback / Review Flow.
   */
  static async sendFeedbackFlowMessage(
    to: string,
    flowId = WHATSAPP_FEEDBACK_FLOW_ID,
    flowCta = 'Review Haircut',
    screen = 'FEEDBACK'
  ): Promise<WhatsAppSendResult> {
    const formattedTo = this.formatPhoneNumber(to);
    const flowToken = `rev_${Date.now()}_${formattedTo.slice(-4)}`;

    return this.sendGraphPayload({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'interactive',
      interactive: {
        type: 'flow',
        header: {
          type: 'text',
          text: 'Ace of Fyt Reviews',
        },
        body: {
          text: 'How was your haircut today? Share your thoughts with Curtis Lee and the team to help us continually elevate your studio experience.',
        },
        footer: {
          text: 'Dissafyt Platform • Cape Town',
        },
        action: {
          name: 'flow',
          parameters: {
            flow_message_version: '3',
            flow_token: flowToken,
            flow_id: flowId,
            flow_cta: flowCta,
            flow_action: 'navigate',
            flow_action_payload: {
              screen,
            },
          },
        },
      },
    });
  }

  /**
   * Sends the native WhatsApp Customer Support & Appointment Help Flow.
   */
  static async sendSupportFlowMessage(
    to: string,
    flowId = WHATSAPP_SUPPORT_FLOW_ID,
    flowCta = 'Appointment Help',
    screen = 'SUPPORT_TICKET'
  ): Promise<WhatsAppSendResult> {
    const formattedTo = this.formatPhoneNumber(to);
    const flowToken = `sup_${Date.now()}_${formattedTo.slice(-4)}`;

    return this.sendGraphPayload({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'interactive',
      interactive: {
        type: 'flow',
        header: {
          type: 'text',
          text: 'Dissafyt Concierge Support',
        },
        body: {
          text: 'Need to reschedule, cancel, or ask Curtis about haircut styling? Submit your inquiry directly and we will assist you immediately.',
        },
        footer: {
          text: 'Dissafyt Platform • Cape Town',
        },
        action: {
          name: 'flow',
          parameters: {
            flow_message_version: '3',
            flow_token: flowToken,
            flow_id: flowId,
            flow_cta: flowCta,
            flow_action: 'navigate',
            flow_action_payload: {
              screen,
            },
          },
        },
      },
    });
  }

  /**
   * Sends an automated post-haircut review prompt with interactive buttons.
   */
  static async sendPostHaircutReviewPrompt(
    to: string,
    clientName = 'there',
    barberName = 'Curtis Lee'
  ): Promise<WhatsAppSendResult> {
    const body = [
      `💈 *HOW WAS YOUR CHAIR SESSION?*`,
      ``,
      `Hi *${clientName}*, we hope you are looking and feeling fresh after your session with *${barberName}* at Ace of Fyt Cape Town!`,
      ``,
      `Your feedback directly shapes our craft. Tap below to share your rating with Curtis:`,
    ].join('\n');

    return this.sendInteractiveButtons(
      to,
      body,
      [
        { id: 'btn_review_flow', title: '⭐ Review Haircut' },
        { id: 'btn_review_5', title: '⭐⭐⭐⭐⭐ 5 Stars' },
        { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
      ],
      'Ace of Fyt Review',
      'Dissafyt Platform'
    );
  }

  /**
   * Sends customer appointment support overview with one-tap reschedule and cancellation actions.
   */
  static async sendSupportOverview(
    to: string,
    clientName = 'there',
    booking?: any
  ): Promise<WhatsAppSendResult> {
    if (booking) {
      const formattedDate = new Date(booking.start_time).toLocaleString('en-ZA', {
        timeZone: 'Africa/Johannesburg',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });

      const body = [
        `💈 *YOUR UPCOMING APPOINTMENT*`,
        ``,
        `Hi *${clientName}*, here are the details for your chair session:`,
        ``,
        `• *Ref:* \`${booking.id.slice(0, 8)}\``,
        `• *Service:* ${booking.service?.name || 'Haircut'}`,
        `• *Barber:* ${booking.staff?.display_name || 'Assigned Barber'}`,
        `• *Time:* ${formattedDate} SAST`,
        `• *Status:* ${booking.status === 'confirmed' ? '✅ Confirmed' : '⏳ ' + booking.status}`,
        ``,
        `How would you like to proceed?`,
      ].join('\n');

      return this.sendInteractiveButtons(
        to,
        body,
        [
          { id: `btn_reschedule_${booking.id}`, title: '🔄 Reschedule' },
          { id: `btn_cancel_${booking.id}`, title: '❌ Cancel Booking' },
          { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
        ],
        'Appointment Support',
        'Ace of Fyt Flagship'
      );
    }

    const body = [
      `ℹ️ *APPOINTMENT & STUDIO HELP*`,
      ``,
      `Hi *${clientName}*, we do not see an active upcoming booking linked to your number.`,
      ``,
      `Would you like to reserve a chair session, view our studio details, or talk directly with Curtis?`,
    ].join('\n');

    return this.sendInteractiveButtons(
      to,
      body,
      [
        { id: 'btn_book_flow', title: '✂️ Book Haircut' },
        { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
        { id: 'btn_studio_info', title: '📍 Studio & Hours' },
      ],
      'Dissafyt Support',
      'Ace of Fyt Flagship'
    );
  }

  /**
   * Sends the primary Interactive List Menu for reliable self-service inside WhatsApp
   * (no fragile external Meta Flow dependency required).
   */
  static async sendMainMenu(to: string, userName = 'there'): Promise<WhatsAppSendResult> {
    const body = [
      `🔥 *WELCOME TO DISSAFYT & ACE OF FYT*`,
      ``,
      `Hi *${userName}*, tap *Open Menu* below to book a cut, check your appointment, pay via PayFast, link/verify your account, or reach Curtis.`,
    ].join('\n');

    return this.sendInteractiveList(
      to,
      body,
      'Open Menu',
      [
        {
          title: 'Barbershop & Booking',
          rows: [
            { id: 'menu_book', title: '✂️ Book Haircut', description: 'Pick branch, service, date & time slot' },
            { id: 'menu_house_call', title: '🏠 House Call (Mobile)', description: 'Barber comes to you • Live travel quote' },
            { id: 'menu_bookings', title: '📅 My Bookings', description: 'View, reschedule, cancel or pay' },
            { id: 'menu_locations', title: '📍 Studios & Hours', description: 'Branch addresses, hours & maps' },
          ],
        },
        {
          title: 'Account & Support',
          rows: [
            { id: 'menu_account', title: '👤 Account / Verify', description: 'Link & verify your email with WhatsApp' },
            { id: 'menu_pay', title: '💳 PayFast Pay-Me', description: 'Get a secure payment link right here' },
            { id: 'menu_curtis', title: '💬 Talk with Curtis', description: 'Chat directly with studio concierge' },
          ],
        },
      ],
      'Dissafyt Concierge',
      'Ace of Fyt • Cape Town'
    );
  }

  /**
   * Generates a secure PayFast "Pay-Me" checkout link for bookings or custom amounts.
   */
  static generatePayMeLink(params: {
    bookingId?: string;
    orderId?: string;
    amount: number;
    itemName: string;
    customerPhone?: string;
    customerName?: string;
  }): string {
    const siteUrl = getCanonicalSiteUrl();

    const searchParams = new URLSearchParams();
    if (params.bookingId) searchParams.set('booking_id', params.bookingId);
    if (params.orderId) searchParams.set('order_id', params.orderId);
    searchParams.set('amount', params.amount.toFixed(2));
    searchParams.set('item', params.itemName);
    if (params.customerPhone) searchParams.set('phone', params.customerPhone);
    if (params.customerName) searchParams.set('name', params.customerName);

    return `${siteUrl}/pay?${searchParams.toString()}`;
  }

  /**
   * Sends a 6-digit WhatsApp verification OTP for client phone authentication.
   */
  static async sendVerificationCode(to: string, code: string): Promise<WhatsAppSendResult> {
    const body = [
      `🔒 *DISSAFYT VERIFICATION CODE*`,
      ``,
      `Your verification code is: *${code}*`,
      ``,
      `Enter this code to verify your phone number. This code expires in 10 minutes.`,
      `For security, never share this code with anyone.`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_AUTH_OTP,
      [code],
      () => this.sendTextMessage(to, body),
      code
    );
  }

  /**
   * Sends an automated booking confirmation WhatsApp message with instant PayFast Pay-Me link.
   */
  static async sendBookingConfirmation(
    to: string,
    booking: {
      id: string;
      customerName: string;
      serviceName: string;
      barberName: string;
      dateTimeFormatted: string;
      amount: number;
      isSubscriptionCovered?: boolean;
      isPaid?: boolean;
      locationName?: string;
      locationAddress?: string;
      directionsUrl?: string;
      googleMapsUrl?: string;
    }
  ): Promise<WhatsAppSendResult> {
    const payMeLink = this.generatePayMeLink({
      bookingId: booking.id,
      amount: booking.amount,
      itemName: `Ace of Fyt: ${booking.serviceName}`,
      customerName: booking.customerName,
      customerPhone: to,
    });

    const paymentLine = booking.isSubscriptionCovered || booking.amount === 0
      ? `💎 *Payment:* Included in VIP Membership (R 0.00)`
      : booking.isPaid
      ? `✅ *Paid Online:* R ${booking.amount.toFixed(2)}`
      : `💵 *Payment Due:* R ${booking.amount.toFixed(2)}`;

    const locationName = booking.locationName || 'Dissafyt Studio - Bernie';
    const destinationAddress = booking.locationAddress || '1 Norwalk Way, Bernadino Heights, Kraaifontein, 7570';
    const directionsUrl =
      booking.directionsUrl ||
      booking.googleMapsUrl ||
      `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destinationAddress + ', South Africa')}`;

    const body = [
      `✂️ *ACE OF FYT // BOOKING CONFIRMED*`,
      ``,
      `Hi *${booking.customerName}*, your appointment is locked in:`,
      ``,
      `💈 *Service:* ${booking.serviceName}`,
      `👤 *Barber:* ${booking.barberName}`,
      `📅 *Date & Time:* ${booking.dateTimeFormatted}`,
      `📍 *Studio:* ${locationName}`,
      `🏢 *Address:* ${destinationAddress}`,
      `🗺️ *Turn-by-Turn Directions:*`,
      `${directionsUrl}`,
      paymentLine,
      ``,
      booking.amount > 0 && !booking.isSubscriptionCovered && !booking.isPaid
        ? `👉 *Settle Online (PayFast Pay-Me):*\n${payMeLink}\n\n_Or pay via card machine in the chair on arrival._`
        : `See you in the chair!`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_BOOKING_CONFIRMED,
      [booking.customerName, booking.serviceName, booking.barberName, booking.dateTimeFormatted, locationName],
      () =>
        this.sendInteractiveButtons(
          to,
          body,
          [
            { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
            { id: 'btn_studio_info', title: '📍 Directions' },
          ],
          'Booking Confirmed'
        )
    );
  }

  /**
   * Notifies the assigned barber (or branch staff) when a booking is confirmed.
   * Supports optional approved Meta utility template via WHATSAPP_TPL_BARBER_NEW_BOOKING
   * so alerts deliver even outside Meta's 24-hour freeform session window.
   */
  static async sendBarberNewBookingAlert(
    to: string,
    booking: {
      id: string;
      barberName: string;
      locationName: string;
      customerName: string;
      customerPhone?: string | null;
      serviceName: string;
      dateTimeFormatted: string;
      amount: number;
      paymentLabel: string;
    }
  ): Promise<WhatsAppSendResult> {
    const clientLine = booking.customerPhone
      ? `${booking.customerName} (+${booking.customerPhone.replace(/[^0-9]/g, '')})`
      : booking.customerName;
    const body = [
      `🔔 *NEW CONFIRMED BOOKING — ${booking.locationName.toUpperCase()}*`,
      ``,
      `Hi *${booking.barberName}*, you have a new confirmed appointment:`,
      ``,
      `• *Ref:* \`${booking.id.slice(0, 8)}\``,
      `• *Client:* ${clientLine}`,
      `• *Service:* ${booking.serviceName}`,
      `• *When:* ${booking.dateTimeFormatted}`,
      `• *Payment:* ${booking.paymentLabel} (R ${booking.amount.toFixed(2)})`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_BARBER_NEW_BOOKING,
      [booking.locationName, booking.customerName, booking.serviceName, booking.dateTimeFormatted, booking.paymentLabel],
      () => this.sendTextMessage(to, body)
    );
  }

  /**
   * Sends an automated 2-hour pre-appointment reminder WhatsApp message.
   */
  static async sendBookingReminder(
    to: string,
    booking: {
      id: string;
      customerName: string;
      serviceName: string;
      barberName: string;
      timeFormatted: string;
      amount: number;
      isSubscriptionCovered?: boolean;
      locationName?: string;
      locationAddress?: string;
      directionsUrl?: string;
      googleMapsUrl?: string;
    }
  ): Promise<WhatsAppSendResult> {
    const locationName = booking.locationName || 'Dissafyt Studio - Bernie';
    const destinationAddress = booking.locationAddress || '1 Norwalk Way, Bernadino Heights, Kraaifontein, 7570';
    const directionsUrl =
      booking.directionsUrl ||
      booking.googleMapsUrl ||
      `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destinationAddress + ', South Africa')}`;

    const body = [
      `⏳ *ACE OF FYT APPOINTMENT REMINDER*`,
      ``,
      `Hi *${booking.customerName}*, your chair session is coming up in *2 hours*!`,
      ``,
      `💈 *Service:* ${booking.serviceName}`,
      `👤 *Barber:* ${booking.barberName}`,
      `⏰ *Time:* ${booking.timeFormatted} (SAST)`,
      `📍 *Studio:* ${locationName}`,
      `🏢 *Address:* ${destinationAddress}`,
      `🗺️ *Directions:* ${directionsUrl}`,
      ``,
      `Please arrive 5 minutes early. If you need to reschedule or talk to Curtis, tap below.`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_BOOKING_REMINDER,
      [booking.customerName, booking.serviceName, booking.barberName, `${booking.timeFormatted} SAST`, locationName],
      () =>
        this.sendInteractiveButtons(
          to,
          body,
          [
            { id: 'btn_on_my_way', title: '✅ On My Way' },
            { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
          ],
          '2-Hour Reminder'
        )
    );
  }

  /**
   * Sends paid commerce order confirmation on WhatsApp (mirrors EmailService.sendOrderConfirmation).
   */
  static async sendOrderConfirmation(
    to: string,
    payload: {
      orderNumber: string;
      customerName: string;
      itemsSummary: string;
      total: number;
      trackingUrl?: string;
    }
  ): Promise<WhatsAppSendResult> {
    const url = payload.trackingUrl || `${getCanonicalSiteUrl()}/account`;
    const body = [
      `🛍️ *DISSAFYT // ORDER CONFIRMED*`,
      ``,
      `Hi *${payload.customerName}*, thank you for your order!`,
      ``,
      `🧾 *Order #:* ${payload.orderNumber}`,
      `📦 *Items:* ${payload.itemsSummary}`,
      `💳 *Total Paid:* R ${payload.total.toFixed(2)}`,
      ``,
      `Track your order & fulfillment updates:`,
      `${url}`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_ORDER_CONFIRMED,
      [payload.customerName, payload.orderNumber, `R ${payload.total.toFixed(2)}`],
      () =>
        this.sendInteractiveButtons(
          to,
          body,
          [
            { id: 'btn_talk_curtis', title: '💬 Concierge Help' },
            { id: 'btn_book_flow', title: '✂️ Book Haircut' },
          ],
          'Order Confirmed'
        )
    );
  }

  /**
   * Sends pre-order deposit receipt on WhatsApp (mirrors EmailService.sendPreorderDepositReceipt).
   */
  static async sendPreorderDepositReceipt(
    to: string,
    payload: {
      orderNumber: string;
      customerName: string;
      itemsSummary: string;
      depositPaid: number;
      balanceDue: number;
      trackingUrl?: string;
    }
  ): Promise<WhatsAppSendResult> {
    const url = payload.trackingUrl || `${getCanonicalSiteUrl()}/account`;
    const body = [
      `🔥 *DISSAFYT // PRE-ORDER DEPOSIT LOCKED*`,
      ``,
      `Hi *${payload.customerName}*, your manufacturing spot is reserved!`,
      ``,
      `🧾 *Order #:* ${payload.orderNumber}`,
      `👕 *Garments:* ${payload.itemsSummary}`,
      `✅ *Deposit Paid:* R ${payload.depositPaid.toFixed(2)}`,
      `⏳ *Balance Due on Drop Readiness:* R ${payload.balanceDue.toFixed(2)}`,
      ``,
      `View your order:`,
      `${url}`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_PREORDER_DEPOSIT,
      [payload.customerName, payload.orderNumber, `R ${payload.depositPaid.toFixed(2)}`, `R ${payload.balanceDue.toFixed(2)}`],
      () =>
        this.sendInteractiveButtons(
          to,
          body,
          [{ id: 'btn_talk_curtis', title: '💬 Concierge Help' }],
          'Pre-Order Reserved'
        )
    );
  }

  /**
   * Sends pre-order balance settled receipt on WhatsApp (mirrors EmailService.sendPreorderBalanceSettledReceipt).
   */
  static async sendPreorderBalanceSettledReceipt(
    to: string,
    payload: {
      orderNumber: string;
      customerName: string;
      totalPaid: number;
      balanceSettled: number;
      trackingUrl?: string;
    }
  ): Promise<WhatsAppSendResult> {
    const url = payload.trackingUrl || `${getCanonicalSiteUrl()}/account`;
    const body = [
      `✅ *DISSAFYT // ORDER FULLY SETTLED*`,
      ``,
      `Hi *${payload.customerName}*, your remaining balance of *R ${payload.balanceSettled.toFixed(2)}* for Order *#${payload.orderNumber}* has been received.`,
      ``,
      `💳 *Total Paid:* R ${payload.totalPaid.toFixed(2)}`,
      ``,
      `Track fulfillment & pickup:`,
      `${url}`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_PREORDER_SETTLED,
      [payload.customerName, payload.orderNumber, `R ${payload.totalPaid.toFixed(2)}`],
      () => this.sendTextMessage(to, body)
    );
  }

  /**
   * Sends batch unlocked PayFast settlement link on WhatsApp (mirrors EmailService.sendBatchUnlockedPaymentNotice).
   */
  static async sendBatchUnlockedPaymentNotice(
    to: string,
    payload: {
      orderNumber: string;
      customerName: string;
      productName: string;
      totalAmount: number;
      paymentUrl: string;
    }
  ): Promise<WhatsAppSendResult> {
    const body = [
      `🚀 *BATCH UNLOCKED // SETTLEMENT READY*`,
      ``,
      `Hi *${payload.customerName}*, the *${payload.productName}* drop batch has hit target and unlocked!`,
      ``,
      `🧾 *Order #:* ${payload.orderNumber}`,
      `💳 *Amount Due:* R ${payload.totalAmount.toFixed(2)}`,
      ``,
      `👉 *Complete Your 48h Settlement on PayFast:*`,
      `${payload.paymentUrl}`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_BATCH_UNLOCKED,
      [payload.customerName, payload.productName, payload.orderNumber, `R ${payload.totalAmount.toFixed(2)}`, payload.paymentUrl],
      () =>
        this.sendInteractiveButtons(
          to,
          body,
          [{ id: 'btn_talk_curtis', title: '💬 Concierge Help' }],
          'Batch Unlocked'
        )
    );
  }

  /**
   * Sends courier shipping & waybill alert on WhatsApp (mirrors EmailService.sendShippingUpdate).
   */
  static async sendShippingUpdate(
    to: string,
    payload: {
      orderNumber: string;
      customerName: string;
      courierName: string;
      trackingNumber: string;
      destinationCity: string;
    }
  ): Promise<WhatsAppSendResult> {
    const body = [
      `🚚 *DISSAFYT // ORDER DISPATCHED*`,
      ``,
      `Hi *${payload.customerName}*, your Order *#${payload.orderNumber}* is on the move to *${payload.destinationCity}*!`,
      ``,
      `📦 *Courier:* ${payload.courierName}`,
      `🔎 *Waybill / Tracking:* \`${payload.trackingNumber}\``,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_SHIPPING_UPDATE,
      [payload.customerName, payload.orderNumber, payload.courierName, payload.trackingNumber],
      () => this.sendTextMessage(to, body)
    );
  }

  /**
   * Sends Founder's Pass activation welcome on WhatsApp (mirrors FounderPassService email).
   */
  static async sendFounderPassWelcome(
    to: string,
    payload: {
      customerName: string;
      passNumber: string;
    }
  ): Promise<WhatsAppSendResult> {
    const body = [
      `👑 *WELCOME TO THE FOUNDER'S CIRCLE*`,
      ``,
      `Hey *${payload.customerName}*, your Dissafyt Founder Pass (\`${payload.passNumber}\`) is now active with *12 Master Haircuts* included!`,
      ``,
      `Book online at ${getCanonicalSiteUrl()}/book or right here in WhatsApp by tapping *Book Haircut*.`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_FOUNDER_WELCOME,
      [payload.customerName, payload.passNumber],
      () =>
        this.sendInteractiveButtons(
          to,
          body,
          [
            { id: 'btn_book_flow', title: '✂️ Book First Cut' },
            { id: 'btn_talk_curtis', title: '💬 Talk with Curtis' },
          ],
          'Founder Pass Active'
        )
    );
  }

  /**
   * Sends Founder's Pass cut redemption confirmation on WhatsApp (mirrors FounderPassService email).
   */
  static async sendFounderPassRedemption(
    to: string,
    payload: {
      customerName: string;
      passNumber: string;
      cutNumber: number;
      cutsRemaining: number;
    }
  ): Promise<WhatsAppSendResult> {
    const body = [
      `✂️ *FOUNDER PASS CUT #${payload.cutNumber} REDEEMED*`,
      ``,
      `Hey *${payload.customerName}*, 1 haircut has been redeemed from Pass \`${payload.passNumber}\` (R 0.00 charged).`,
      ``,
      `💎 *Remaining Balance:* ${payload.cutsRemaining} of 12 cuts available.`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_FOUNDER_REDEEM,
      [payload.customerName, String(payload.cutNumber), payload.passNumber, String(payload.cutsRemaining)],
      () => this.sendTextMessage(to, body)
    );
  }

  /**
   * Sends proactive WhatsApp alert if a VIP membership recurring debit bounces (`past_due`).
   */
  static async sendSubscriptionBouncedAlert(
    to: string,
    payload: {
      customerName: string;
      planName: string;
      amount: number;
    }
  ): Promise<WhatsAppSendResult> {
    const accountUrl = `${getCanonicalSiteUrl()}/account`;
    const body = [
      `⚠️ *VIP MEMBERSHIP PAYMENT BOUNCED*`,
      ``,
      `Hi *${payload.customerName}*, your monthly debit order of *R ${payload.amount.toFixed(2)}* for *${payload.planName}* was declined by your bank.`,
      ``,
      `Your included R0.00 cuts are paused until settled. Click below to pay & reactivate in 1 tap:`,
      `${accountUrl}`,
    ].join('\n');

    return this.sendWithTemplateFallback(
      to,
      process.env.WHATSAPP_TPL_SUB_BOUNCED,
      [payload.customerName, payload.planName, `R ${payload.amount.toFixed(2)}`, accountUrl],
      () =>
        this.sendInteractiveButtons(
          to,
          body,
          [{ id: 'btn_talk_curtis', title: '💬 Talk with Curtis' }],
          'Membership Past Due'
        )
    );
  }
}
