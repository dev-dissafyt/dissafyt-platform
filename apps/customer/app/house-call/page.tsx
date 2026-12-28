'use client';

import React, { useEffect, useState, useCallback, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  MapPin,
  Navigation,
  Scissors,
  Clock,
  ShieldCheck,
  Star,
  Loader2,
  Car,
  AlertCircle,
  CheckCircle2,
  ArrowLeft,
  Lock,
} from 'lucide-react';
import { getSupabaseBrowserClient } from '@dissafyt/database';

interface ServiceOption {
  id: string;
  name: string;
  price: number;
  duration_minutes?: number;
  is_active?: boolean;
  is_subscription?: boolean;
}

interface QuoteData {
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
  matchedBarber: {
    staffId: string;
    displayName: string;
    ratingAvg: number;
    ratingCount: number;
    distanceKm: number;
    etaMinutes: number;
  };
  candidatesCount: number;
}

const STATUS_LABELS: Record<string, { label: string; desc: string; color: string }> = {
  searching: { label: 'Searching Nearby Barbers', desc: 'Matching the closest online barber...', color: 'text-amber-400' },
  offered: { label: 'Pinging Nearest Barber', desc: 'Waiting up to 45s for barber to accept...', color: 'text-amber-400' },
  accepted: { label: 'Barber Confirmed', desc: 'Your barber accepted and is preparing their kit.', color: 'text-emerald-400' },
  en_route: { label: 'On The Way', desc: 'Your barber is travelling to your location.', color: 'text-sky-400' },
  arrived: { label: 'Barber Has Arrived', desc: 'Give your 4-digit Arrival PIN to start your cut.', color: 'text-emerald-400' },
  completed: { label: 'Cut Completed', desc: 'PIN verified & payment released to your barber.', color: 'text-emerald-400' },
  cancelled: { label: 'Cancelled', desc: 'This house-call request was cancelled.', color: 'text-zinc-400' },
  no_barber_available: { label: 'No Barber Available', desc: 'All nearby mobile barbers are currently busy.', color: 'text-red-400' },
};

function HouseCallContent() {
  const searchParams = useSearchParams();
  const initialId = searchParams.get('id');

  const [services, setServices] = useState<ServiceOption[]>([]);
  const [selectedServiceId, setSelectedServiceId] = useState('');
  const [clientLat, setClientLat] = useState<number>(-33.865);
  const [clientLng, setClientLng] = useState<number>(18.726);
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'locating' | 'ready' | 'error'>('idle');
  const [clientAddress, setClientAddress] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [notes, setNotes] = useState('');

  const [quote, setQuote] = useState<QuoteData | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);

  const [requesting, setRequesting] = useState(false);
  const [activeRequest, setActiveRequest] = useState<any | null>(null);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(initialId);
  const [rating, setRating] = useState(5);
  const [reviewText, setReviewText] = useState('');
  const [ratingSent, setRatingSent] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Load services & prefill authenticated user profile
  useEffect(() => {
    async function init() {
      try {
        const res = await fetch('/api/services');
        if (res.ok) {
          const data = await res.json();
          const list: ServiceOption[] = (Array.isArray(data) ? data : data.services || []).filter(
            (s: ServiceOption) => s.is_active !== false && !s.is_subscription
          );
          setServices(list);
          if (list.length > 0) setSelectedServiceId(list[0].id);
        }
      } catch {
        // non-blocking
      }

      try {
        const supabase = getSupabaseBrowserClient();
        const { data } = await supabase.auth.getSession();
        if (data?.session?.access_token) {
          const meRes = await fetch('/api/users/me', {
            headers: { Authorization: `Bearer ${data.session.access_token}` },
          });
          if (meRes.ok) {
            const p = await meRes.json();
            if (p.full_name) setCustomerName(p.full_name);
            if (p.phone) setCustomerPhone(p.phone);
            if (p.email) setCustomerEmail(p.email);
          }
        }
      } catch {
        // non-blocking
      }
    }
    init();
  }, []);

  const fetchEstimate = useCallback(
    async (lat: number, lng: number, serviceId: string) => {
      if (!serviceId) return;
      setLoadingQuote(true);
      setQuoteError(null);
      try {
        const res = await fetch(`/api/house-calls?lat=${lat}&lng=${lng}&serviceId=${encodeURIComponent(serviceId)}`);
        const data = await res.json();
        if (data.available && data.quote) {
          setQuote(data.quote);
        } else {
          setQuote(null);
          setQuoteError(data.error || 'No online barbers nearby.');
        }
      } catch {
        setQuote(null);
        setQuoteError('Could not calculate live quote.');
      } finally {
        setLoadingQuote(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!requestId && selectedServiceId) {
      fetchEstimate(clientLat, clientLng, selectedServiceId);
    }
  }, [clientLat, clientLng, selectedServiceId, requestId, fetchEstimate]);

  // Poll live trip status every 5 seconds
  useEffect(() => {
    if (!requestId) return;
    let active = true;

    async function poll() {
      try {
        const res = await fetch(`/api/house-calls/${requestId}`);
        if (!res.ok) return;
        const data = await res.json();
        if (active && data.request) {
          setActiveRequest(data.request);
          setPaymentUrl(data.paymentUrl || null);
          if (data.request.client_rating) setRatingSent(true);
        }
      } catch {
        // retry on next interval
      }
    }

    poll();
    const timer = setInterval(poll, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [requestId]);

  function handleUseGps() {
    if (!navigator.geolocation) {
      setGpsStatus('error');
      return;
    }
    setGpsStatus('locating');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setClientLat(pos.coords.latitude);
        setClientLng(pos.coords.longitude);
        setGpsStatus('ready');
      },
      () => {
        setGpsStatus('error');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function handleRequestBarber(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    if (!customerName.trim() || !customerPhone.trim() || !clientAddress.trim() || !selectedServiceId) {
      setErrorMsg('Please fill in your name, WhatsApp number, address, and service.');
      return;
    }

    setRequesting(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;

      const res = await fetch('/api/house-calls', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          customerEmail: customerEmail.trim() || undefined,
          serviceId: selectedServiceId,
          clientLat,
          clientLng,
          clientAddress: clientAddress.trim(),
          notes: notes.trim() || undefined,
        }),
      });
      const result = await res.json();
      if (!res.ok || !result.success || !result.request) {
        throw new Error(result.error || 'Could not dispatch barber.');
      }

      setActiveRequest(result.request);
      setPaymentUrl(result.paymentUrl || null);
      setRequestId(result.request.id);
    } catch (err: any) {
      setErrorMsg(err.message || 'Dispatch failed.');
    } finally {
      setRequesting(false);
    }
  }

  async function handleRateBarber() {
    if (!requestId) return;
    await fetch(`/api/house-calls/${requestId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'rate', rating, review: reviewText }),
    });
    setRatingSent(true);
  }

  async function handleCancelRequest() {
    if (!requestId) return;
    await fetch(`/api/house-calls/${requestId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancel' }),
    });
    setActiveRequest((prev: any) => (prev ? { ...prev, status: 'cancelled' } : prev));
  }

  const statusInfo = activeRequest ? STATUS_LABELS[activeRequest.status] || STATUS_LABELS.searching : null;

  return (
    <div className="container mx-auto max-w-2xl px-4 sm:px-6 py-10 space-y-6">
      <div className="flex items-center justify-between">
        <Link href="/" className="inline-flex items-center gap-1.5 text-xs font-mono text-zinc-400 hover:text-white">
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Home
        </Link>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-950/40 px-3 py-1 text-[10px] font-mono uppercase text-emerald-400">
          <Car className="w-3 h-3" /> Mobile House Call
        </span>
      </div>

      {activeRequest ? (
        <div className="rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-8 space-y-6 shadow-2xl">
          <div className="space-y-1">
            <p className="text-[11px] font-mono text-zinc-500 uppercase">{activeRequest.request_number}</p>
            <h1 className={`font-display text-3xl font-black uppercase ${statusInfo?.color || 'text-white'}`}>
              {statusInfo?.label}
            </h1>
            <p className="text-sm text-zinc-400">{statusInfo?.desc}</p>
          </div>

          {/* 4-Digit Arrival PIN */}
          {['accepted', 'en_route', 'arrived'].includes(activeRequest.status) && (
            <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-5 text-center space-y-1">
              <div className="text-[11px] font-mono uppercase tracking-widest text-amber-400 flex items-center justify-center gap-1.5">
                <Lock className="w-3.5 h-3.5" /> Your 4-Digit Arrival PIN
              </div>
              <div className="font-mono text-4xl font-black tracking-[0.35em] text-white">
                {activeRequest.arrival_pin}
              </div>
              <p className="text-xs text-zinc-300">
                Give this PIN to your barber only when they arrive to unlock your cut &amp; release payment.
              </p>
            </div>
          )}

          {/* Assigned Barber */}
          {activeRequest.assigned_staff && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 flex items-center justify-between">
              <div>
                <div className="text-[11px] font-mono text-zinc-500 uppercase">Matched Barber</div>
                <div className="text-lg font-bold text-white">{activeRequest.assigned_staff.display_name}</div>
                <div className="text-xs text-amber-400 font-mono flex items-center gap-1">
                  <Star className="w-3 h-3 fill-amber-400" />
                  {Number(activeRequest.assigned_staff.rating_avg || 5).toFixed(1)} ({activeRequest.assigned_staff.rating_count || 0})
                </div>
              </div>
              <div className="text-right font-mono">
                <div className="text-xs text-zinc-400">{activeRequest.distance_km} km</div>
                <div className="text-sm text-emerald-400 font-bold">
                  {activeRequest.status === 'arrived' ? 'Here now' : 'Active'}
                </div>
              </div>
            </div>
          )}

          {/* Itemized Price Breakdown */}
          <div className="rounded-2xl border border-zinc-800 bg-black/50 p-4 space-y-2 text-xs font-mono">
            <div className="flex justify-between text-zinc-300">
              <span>{activeRequest.service_name}</span>
              <span>R {Number(activeRequest.service_price).toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-amber-300">
              <span>Barber Travel Fee ({activeRequest.distance_km} km)</span>
              <span>R {Number(activeRequest.travel_fee).toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-zinc-400">
              <span>Platform Fee ({activeRequest.platform_fee_pct}%)</span>
              <span>R {Number(activeRequest.platform_fee).toFixed(2)}</span>
            </div>
            <div className="flex justify-between text-sm font-black text-white pt-2 border-t border-zinc-800">
              <span>Total</span>
              <span className="text-amber-400">R {Number(activeRequest.total_amount).toFixed(2)}</span>
            </div>
          </div>

          {paymentUrl && activeRequest.payment_status !== 'released' && activeRequest.status !== 'cancelled' && (
            <a
              href={paymentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full text-center rounded-xl bg-amber-500 hover:bg-amber-400 py-3 text-xs font-black uppercase tracking-wider text-black transition-all"
            >
              Pay R {Number(activeRequest.total_amount).toFixed(2)} on PayFast
            </a>
          )}

          {activeRequest.status === 'completed' && !ratingSent && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-3">
              <div className="text-sm font-bold text-white">Rate your barber</div>
              <div className="flex gap-2">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setRating(n)}
                    className={`px-3 py-2 rounded-lg border text-sm font-bold ${
                      rating >= n ? 'border-amber-400 bg-amber-500/20 text-amber-300' : 'border-zinc-700 text-zinc-500'
                    }`}
                  >
                    ★
                  </button>
                ))}
              </div>
              <input
                value={reviewText}
                onChange={(e) => setReviewText(e.target.value)}
                placeholder="Quick note (optional)"
                className="w-full rounded-xl border border-zinc-800 bg-black px-3 py-2 text-xs text-white"
              />
              <button
                type="button"
                onClick={handleRateBarber}
                className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 py-2.5 text-xs font-black uppercase text-black"
              >
                Submit Rating
              </button>
            </div>
          )}

          {ratingSent && activeRequest.status === 'completed' && (
            <div className="flex items-center gap-2 text-emerald-400 text-xs font-mono">
              <CheckCircle2 className="w-4 h-4" /> Thanks for rating your cut!
            </div>
          )}

          {['searching', 'offered', 'accepted'].includes(activeRequest.status) && (
            <button
              type="button"
              onClick={handleCancelRequest}
              className="w-full rounded-xl border border-zinc-800 hover:border-red-500/50 py-2.5 text-xs font-mono text-zinc-400 hover:text-red-400 transition-colors"
            >
              Cancel Request
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-8 space-y-6 shadow-2xl">
          <div className="space-y-1.5">
            <h1 className="font-display text-3xl sm:text-4xl font-black uppercase text-white">
              Request a Mobile Barber
            </h1>
            <p className="text-sm text-zinc-400">
              Pin your location, see the live travel fee upfront, and get matched to the nearest online Dissafyt barber.
            </p>
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-red-500/40 bg-red-950/30 p-3 text-xs text-red-300 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleRequestBarber} className="space-y-4">
            {/* Location */}
            <div className="space-y-2">
              <label className="text-xs font-mono uppercase text-zinc-400">Your Location</label>
              <button
                type="button"
                onClick={handleUseGps}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-950/30 hover:bg-emerald-900/40 py-2.5 text-xs font-bold text-emerald-300 transition-all"
              >
                <Navigation className="w-3.5 h-3.5" />
                {gpsStatus === 'locating'
                  ? 'Getting GPS location...'
                  : gpsStatus === 'ready'
                  ? `GPS Locked (${clientLat.toFixed(4)}, ${clientLng.toFixed(4)})`
                  : 'Use My Live GPS Location'}
              </button>
              <input
                type="text"
                required
                value={clientAddress}
                onChange={(e) => setClientAddress(e.target.value)}
                placeholder="Street address, complex, or landmark"
                className="w-full rounded-xl border border-zinc-800 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
              />
            </div>

            {/* Service */}
            <div className="space-y-1.5">
              <label className="text-xs font-mono uppercase text-zinc-400">Service</label>
              <select
                value={selectedServiceId}
                onChange={(e) => setSelectedServiceId(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-black px-3.5 py-2.5 text-sm text-white focus:border-amber-500 focus:outline-none"
              >
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} — R {Number(s.price).toFixed(0)}
                  </option>
                ))}
              </select>
            </div>

            {/* Contact */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                required
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Full name"
                className="rounded-xl border border-zinc-800 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
              />
              <input
                type="tel"
                required
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="WhatsApp number (082...)"
                className="rounded-xl border border-zinc-800 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
              />
            </div>
            <input
              type="email"
              value={customerEmail}
              onChange={(e) => setCustomerEmail(e.target.value)}
              placeholder="Email (optional, for receipt)"
              className="w-full rounded-xl border border-zinc-800 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
            />
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Gate code / parking note (optional)"
              className="w-full rounded-xl border border-zinc-800 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
            />

            {/* Live Pricing Card with Explicit Travel Fee */}
            <div className="rounded-2xl border border-zinc-800 bg-black/70 p-4 space-y-2.5">
              {loadingQuote ? (
                <div className="flex items-center gap-2 text-xs font-mono text-zinc-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Finding nearest online barber...
                </div>
              ) : quote ? (
                <>
                  <div className="flex items-center justify-between text-xs pb-2 border-b border-zinc-900">
                    <span className="text-emerald-400 font-bold flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                      {quote.matchedBarber.displayName} ({quote.matchedBarber.ratingAvg.toFixed(1)}★)
                    </span>
                    <span className="font-mono text-zinc-400 flex items-center gap-1">
                      <Clock className="w-3 h-3" /> ~{quote.etaMinutes} min ({quote.distanceKm} km)
                    </span>
                  </div>
                  <div className="space-y-1.5 text-xs font-mono">
                    <div className="flex justify-between text-zinc-300">
                      <span>{quote.serviceName}</span>
                      <span>R {quote.servicePrice.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-amber-300">
                      <span>
                        Travel Fee (R{quote.travelBaseFee.toFixed(0)} + {quote.distanceKm}km × R{quote.travelRatePerKm.toFixed(0)})
                      </span>
                      <span>R {quote.travelFee.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-zinc-400">
                      <span>Platform Fee ({quote.platformFeePct}%)</span>
                      <span>R {quote.platformFee.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-sm font-black text-white pt-2 border-t border-zinc-800">
                      <span>Total</span>
                      <span className="text-amber-400">R {quote.totalAmount.toFixed(2)}</span>
                    </div>
                  </div>
                </>
              ) : (
                <div className="text-xs font-mono text-zinc-400 flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-amber-500 shrink-0" />
                  <span>{quoteError || 'Pick a service to see live pricing.'}</span>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={requesting || !quote}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 py-3.5 text-sm font-black uppercase tracking-wider text-black transition-all"
            >
              {requesting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Dispatching Nearest Barber...
                </>
              ) : (
                <>
                  <Scissors className="w-4 h-4" />
                  Request Barber Now{quote ? ` — R ${quote.totalAmount.toFixed(2)}` : ''}
                </>
              )}
            </button>

            <p className="text-[11px] font-mono text-zinc-500 text-center flex items-center justify-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              4-digit Arrival PIN protects your cut &amp; releases payout on completion
            </p>
          </form>
        </div>
      )}
    </div>
  );
}

export default function HouseCallPage() {
  return (
    <Suspense
      fallback={
        <div className="container mx-auto max-w-2xl px-4 py-16 text-center text-zinc-400 font-mono text-sm">
          Loading mobile dispatch...
        </div>
      }
    >
      <HouseCallContent />
    </Suspense>
  );
}
