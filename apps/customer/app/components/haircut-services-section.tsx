'use client';

import React from 'react';
import Link from 'next/link';
import { Scissors, MapPin, Clock, ArrowRight } from 'lucide-react';

export interface SimpleHaircutService {
  id: string;
  name: string;
  duration_minutes?: number;
  price: number;
  description?: string | null;
}

interface HaircutServicesSectionProps {
  flagshipLocationName?: string;
  flagshipAddress?: string;
  fatherSonBasePrice?: number;
  extraSonPrice?: number;
  maxSons?: number;
  services?: SimpleHaircutService[];
}

export function HaircutServicesSection({
  flagshipAddress = '1 Norwalk Way, Bernadino Heights',
  fatherSonBasePrice = 190,
  extraSonPrice = 60,
  services = [],
}: HaircutServicesSectionProps) {
  const fallbackServices: SimpleHaircutService[] = [
    {
      id: 'cut-skin-fade',
      name: 'The Ace Skin Fade',
      duration_minutes: 30,
      price: 120,
      description: 'Zero-guard fade, taper, or burst fade with crisp lineup.',
    },
    {
      id: 'cut-precision-master',
      name: 'Master Precision Cut',
      duration_minutes: 35,
      price: 150,
      description: 'Shear texture work, taper finish, and razor neck cleanup.',
    },
    {
      id: 'cut-executive-combo',
      name: 'The Executive Combo',
      duration_minutes: 45,
      price: 220,
      description: 'Skin fade, beard sculpting, and steamed hot towel.',
    },
    {
      id: 'cut-beard-sculpt',
      name: 'Beard Sculpt & Towel',
      duration_minutes: 30,
      price: 100,
      description: 'Razor line shaping, trim, hot towel, and beard butter.',
    },
  ];

  const displayServices = (services.length > 0 ? services : fallbackServices).slice(0, 6);

  return (
    <section
      id="barbershop-section"
      className="relative container mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8"
    >
      <div className="max-w-3xl mx-auto space-y-6">
        {/* Clean Header */}
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-widest text-amber-400 font-bold">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            <span>Barbershop Menu &bull; {flagshipAddress}</span>
          </div>
          <h2 className="font-display text-3xl sm:text-5xl font-black uppercase tracking-tight text-white leading-none">
            Single Cuts & Grooming
          </h2>
          <p className="text-xs sm:text-sm text-zinc-400 max-w-md mx-auto">
            Transparent branch pricing. Father &amp; Son combos start from R {fatherSonBasePrice} (+R {extraSonPrice} per extra son).
          </p>
        </div>

        {/* Minimal Scannable Service List — Zero Button Soup */}
        <div className="rounded-3xl border border-zinc-800 bg-zinc-950/80 divide-y divide-zinc-900 overflow-hidden shadow-xl">
          {displayServices.map((svc) => (
            <div
              key={svc.id}
              className="px-5 sm:px-7 py-4 sm:py-5 flex items-center justify-between gap-4 hover:bg-zinc-900/40 transition-colors"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h3 className="font-display text-base sm:text-lg font-bold text-white">
                    {svc.name}
                  </h3>
                  <span className="text-[11px] font-mono text-zinc-500 inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {svc.duration_minutes || 30} min
                  </span>
                </div>
                {svc.description && (
                  <p className="text-xs text-zinc-400 line-clamp-1">{svc.description}</p>
                )}
              </div>

              <div className="font-mono font-black text-lg text-amber-400 shrink-0">
                R {Number(svc.price).toFixed(0)}
              </div>
            </div>
          ))}
        </div>

        {/* Just 2 Clean Buttons */}
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
          <Link
            href="/book"
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-7 py-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-black font-black text-xs uppercase tracking-wider transition-all shadow-lg shadow-amber-500/10"
          >
            <Scissors className="w-4 h-4" />
            <span>Book a Single Cut</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
          <Link
            href="/book?locate=true"
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-7 py-3.5 rounded-xl border border-zinc-700 hover:border-zinc-500 bg-zinc-900/80 hover:bg-zinc-900 text-zinc-200 hover:text-white font-bold text-xs uppercase tracking-wider transition-all"
          >
            <MapPin className="w-4 h-4 text-emerald-400" />
            <span>Find Closest Branch</span>
          </Link>
        </div>

        <div className="text-center">
          <Link
            href="/house-call"
            className="text-xs font-mono text-zinc-400 hover:text-emerald-400 transition-colors underline underline-offset-4 decoration-zinc-700 hover:decoration-emerald-500"
          >
            Want a barber to come to you? Request a Mobile House Call →
          </Link>
        </div>
      </div>
    </section>
  );
}
