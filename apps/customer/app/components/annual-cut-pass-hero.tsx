'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  Scissors,
  ArrowRight,
  Check,
  ShieldCheck,
  X,
  ShoppingBag,
  Loader2,
  AlertCircle,
} from 'lucide-react';

export interface AnnualCutPassHeroProps {
  headline: string;
  subheadline: string;
  tier1Cuts: number;
  tier1Price: number;
  tier2Cuts: number;
  tier2Price: number;
  apparelDiscountPct: number;
  apparelDiscountItems: number;
  validityMonths: number;
}

export function AnnualCutPassHero({
  headline,
  subheadline,
  tier1Cuts,
  tier1Price,
  tier2Cuts,
  tier2Price,
  apparelDiscountPct,
  apparelDiscountItems,
  validityMonths,
}: AnnualCutPassHeroProps) {
  const [selectedTier, setSelectedTier] = useState<'annual_12' | 'annual_24'>('annual_12');
  const [modalOpen, setModalOpen] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeTier =
    selectedTier === 'annual_12'
      ? { id: 'annual_12' as const, cuts: tier1Cuts, price: tier1Price, cadence: '1 cut / month' }
      : { id: 'annual_24' as const, cuts: tier2Cuts, price: tier2Price, cadence: '2 cuts / month' };

  const tier1PerCut = Math.round(tier1Price / Math.max(1, tier1Cuts));
  const tier2PerCut = Math.round(tier2Price / Math.max(1, tier2Cuts));

  async function handleCheckout(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!name.trim() || !email.trim() || !phone.trim()) {
      setError('Please enter your name, email, and WhatsApp number.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/founders-pass', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          phone: phone.trim(),
          passType: selectedTier,
          pledgeType: 'pay_now',
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Could not start checkout. Please try again.');
      }

      if (data.payfast?.endpoint && data.payfast?.fields) {
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = data.payfast.endpoint;
        Object.entries(data.payfast.fields).forEach(([key, value]) => {
          const input = document.createElement('input');
          input.type = 'hidden';
          input.name = key;
          input.value = String(value);
          form.appendChild(input);
        });
        document.body.appendChild(form);
        form.submit();
        return;
      }

      throw new Error('Payment gateway payload missing. Please try again.');
    } catch (err: any) {
      setError(err.message || 'Payment initiation failed.');
      setSubmitting(false);
    }
  }

  return (
    <>
      <section className="relative container mx-auto max-w-7xl px-4 sm:px-6 pt-6 sm:pt-10 pb-4">
        <div className="relative rounded-3xl border border-zinc-800 bg-gradient-to-br from-black via-zinc-950 to-zinc-950 px-6 py-12 sm:px-12 sm:py-16 lg:py-20 overflow-hidden shadow-2xl">
          {/* Subtle Ambient Glow */}
          <div className="absolute -top-24 left-1/2 -translate-x-1/2 w-[560px] h-[260px] bg-amber-500/10 blur-[120px] rounded-full pointer-events-none" />

          <div className="relative z-10 max-w-3xl mx-auto text-center space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/70 px-3.5 py-1 text-[11px] font-mono uppercase tracking-widest text-amber-400">
              <Scissors className="w-3.5 h-3.5" />
              <span>Dissafyt Annual Cut Pass</span>
            </div>

            <h1 className="font-display text-4xl sm:text-6xl lg:text-7xl font-black uppercase tracking-tight text-white leading-[0.95]">
              {headline}
            </h1>

            <p className="text-sm sm:text-base text-zinc-400 max-w-xl mx-auto leading-relaxed">
              {subheadline}
            </p>

            {/* Clean 2-Tier Selector */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 max-w-xl mx-auto pt-2 text-left">
              <button
                type="button"
                onClick={() => setSelectedTier('annual_12')}
                className={`rounded-2xl p-5 border transition-all duration-200 ${
                  selectedTier === 'annual_12'
                    ? 'border-amber-500 bg-amber-500/10 shadow-lg shadow-amber-500/10'
                    : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-mono uppercase tracking-wider text-zinc-400">
                    1 cut / month
                  </span>
                  <span
                    className={`h-4 w-4 rounded-full border flex items-center justify-center ${
                      selectedTier === 'annual_12' ? 'border-amber-400 bg-amber-400 text-black' : 'border-zinc-600'
                    }`}
                  >
                    {selectedTier === 'annual_12' && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                </div>
                <div className="mt-2 font-display text-2xl font-black text-white">
                  {tier1Cuts} Cuts
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-black text-amber-400">
                    R {tier1Price.toLocaleString('en-ZA')}
                  </span>
                  <span className="text-[11px] font-mono text-zinc-400">
                    ~R{tier1PerCut}/cut
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSelectedTier('annual_24')}
                className={`rounded-2xl p-5 border transition-all duration-200 ${
                  selectedTier === 'annual_24'
                    ? 'border-amber-500 bg-amber-500/10 shadow-lg shadow-amber-500/10'
                    : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-mono uppercase tracking-wider text-zinc-400">
                    2 cuts / month
                  </span>
                  <span
                    className={`h-4 w-4 rounded-full border flex items-center justify-center ${
                      selectedTier === 'annual_24' ? 'border-amber-400 bg-amber-400 text-black' : 'border-zinc-600'
                    }`}
                  >
                    {selectedTier === 'annual_24' && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                </div>
                <div className="mt-2 font-display text-2xl font-black text-white">
                  {tier2Cuts} Cuts
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-black text-amber-400">
                    R {tier2Price.toLocaleString('en-ZA')}
                  </span>
                  <span className="text-[11px] font-mono text-zinc-400">
                    ~R{tier2PerCut}/cut
                  </span>
                </div>
              </button>
            </div>

            {/* Perk line */}
            {apparelDiscountPct > 0 && apparelDiscountItems > 0 && (
              <p className="inline-flex items-center gap-2 text-xs font-mono text-emerald-400">
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>
                  Includes {apparelDiscountPct}% off your first {apparelDiscountItems} clothing pieces
                </span>
              </p>
            )}

            {/* Single Primary CTA */}
            <div className="flex flex-col items-center gap-4 pt-2">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-amber-500 hover:bg-amber-400 px-8 py-4 text-sm font-black uppercase tracking-wider text-black shadow-xl shadow-amber-500/20 transition-all hover:scale-[1.02] w-full sm:w-auto"
              >
                <span>
                  Get Your Year Pass — R {activeTier.price.toLocaleString('en-ZA')}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <Link
                href="/book"
                className="text-xs font-mono text-zinc-400 hover:text-white transition-colors underline underline-offset-4 decoration-zinc-700 hover:decoration-amber-500"
              >
                Just need one cut? Book a single appointment →
              </Link>
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] font-mono text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                Once-off PayFast payment
              </span>
              <span>•</span>
              <span>No monthly debit orders</span>
              <span>•</span>
              <span>Valid {validityMonths} months</span>
            </div>
          </div>
        </div>
      </section>

      {/* Checkout Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="relative w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl space-y-5">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="absolute top-4 right-4 text-zinc-500 hover:text-white transition-colors"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="space-y-1 pr-6">
              <p className="text-[10px] font-mono uppercase tracking-widest text-amber-400">
                Annual Cut Pass Checkout
              </p>
              <h2 className="font-display text-2xl font-black uppercase text-white">
                {activeTier.cuts} Cuts — R {activeTier.price.toLocaleString('en-ZA')}
              </h2>
              <p className="text-xs text-zinc-400">
                {activeTier.cadence} &bull; Valid {validityMonths} months
                {apparelDiscountPct > 0 && apparelDiscountItems > 0
                  ? ` • ${apparelDiscountPct}% off first ${apparelDiscountItems} clothing pieces`
                  : ''}
              </p>
            </div>

            {error && (
              <div className="rounded-xl border border-red-500/40 bg-red-950/30 p-3 text-xs text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleCheckout} className="space-y-3.5">
              <div className="space-y-1">
                <label className="text-[11px] font-mono uppercase text-zinc-400">Full Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full rounded-xl border border-zinc-800 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-mono uppercase text-zinc-400">Email Address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-zinc-800 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-mono uppercase text-zinc-400">WhatsApp Number</label>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="082 123 4567"
                  className="w-full rounded-xl border border-zinc-800 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full mt-2 inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 px-5 py-3 text-xs font-black uppercase tracking-wider text-black transition-all"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Connecting to PayFast...</span>
                  </>
                ) : (
                  <>
                    <span>Pay R {activeTier.price.toLocaleString('en-ZA')} on PayFast</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
              <p className="text-[10px] font-mono text-zinc-500 text-center">
                Once-off secure ZAR payment &bull; Card, Instant EFT, SnapScan
              </p>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
