'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  Power,
  Car,
  MapPin,
  Wallet,
  CheckCircle2,
  XCircle,
  KeyRound,
  Star,
  Loader2,
  Navigation,
} from 'lucide-react';
import { getSupabaseBrowserClient } from '@dissafyt/database';
import { Card, CardHeader, CardTitle, CardContent, Button, Input, Label } from '@dissafyt/ui';

export function BarberHouseCallPanel() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [staff, setStaff] = useState<any | null>(null);
  const [jobs, setJobs] = useState<any[]>([]);
  const [wallet, setWallet] = useState<{ totalAvailable: number; totalTravelEarned: number; totalPlatformFees: number; entries: any[] }>({
    totalAvailable: 0,
    totalTravelEarned: 0,
    totalPlatformFees: 0,
    entries: [],
  });
  const [baseFee, setBaseFee] = useState('30');
  const [perKm, setPerKm] = useState('8');
  const [radiusKm, setRadiusKm] = useState('15');
  const [pinInputs, setPinInputs] = useState<Record<string, string>>({});
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const authHeaders = async () => {
    const supabase = getSupabaseBrowserClient();
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  };

  const loadDashboard = useCallback(async () => {
    try {
      const headers = await authHeaders();
      const res = await fetch('/api/barber/house-calls', { headers });
      if (!res.ok) return;
      const data = await res.json();
      if (data.staff) {
        setStaff(data.staff);
        setBaseFee(String(data.staff.travel_base_fee ?? 30));
        setPerKm(String(data.staff.travel_rate_per_km ?? 8));
        setRadiusKm(String(data.staff.service_radius_km ?? 15));
      }
      setJobs(data.jobs || []);
      if (data.wallet) setWallet(data.wallet);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
    const timer = setInterval(loadDashboard, 10000);
    return () => clearInterval(timer);
  }, [loadDashboard]);

  async function patchPresence(payload: Record<string, any>, successText: string) {
    setSaving(true);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const headers = await authHeaders();
      const res = await fetch('/api/barber/house-calls', {
        method: 'PATCH',
        headers,
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Update failed');
      setStaff(data.staff);
      setStatusMsg(successText);
    } catch (err: any) {
      setErrMsg(err.message);
    } finally {
      setSaving(false);
    }
  }

  function handlePinMyGps() {
    if (!navigator.geolocation) {
      setErrMsg('GPS not available on this device.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        patchPresence(
          { currentLat: pos.coords.latitude, currentLng: pos.coords.longitude },
          'Live GPS pin updated!'
        );
      },
      () => setErrMsg('Could not read GPS location. Allow location permission.')
    );
  }

  async function handleJobAction(jobId: string, action: string, extra?: Record<string, any>) {
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/barber/house-calls/${jobId}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Action failed');
      setStatusMsg(
        action === 'accept'
          ? 'Job accepted! Client received their 4-digit Arrival PIN.'
          : action === 'verify_pin'
          ? 'PIN verified! Earnings added to your wallet.'
          : `Updated: ${action}`
      );
      await loadDashboard();
    } catch (err: any) {
      setErrMsg(err.message);
    }
  }

  if (loading || !staff) return null;

  const isOnline = Boolean(staff.is_online);
  const houseCallsOn = Boolean(staff.house_calls_enabled);
  const offers = jobs.filter((j) => j.status === 'offered');
  const activeJobs = jobs.filter((j) => ['accepted', 'en_route', 'arrived', 'in_progress'].includes(j.status));

  return (
    <Card className="border-emerald-500/30 bg-zinc-950/90 shadow-xl">
      <CardHeader className="border-b border-zinc-900 pb-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className={`h-9 w-9 rounded-xl flex items-center justify-center border ${isOnline ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-400' : 'bg-zinc-900 border-zinc-800 text-zinc-500'}`}>
              <Car className="w-5 h-5" />
            </div>
            <div>
              <CardTitle className="text-lg font-black uppercase text-white">
                Mobile House-Call Dispatch
              </CardTitle>
              <p className="text-xs font-mono text-zinc-400">
                {isOnline && houseCallsOn ? 'LIVE — Receiving nearby requests' : 'Offline — Toggle on to receive house calls'}
                {' • '}Rating: {Number(staff.rating_avg || 5).toFixed(1)}★ ({staff.rating_count || 0})
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={saving}
              onClick={() =>
                patchPresence(
                  { isOnline: !isOnline, houseCallsEnabled: !isOnline ? true : houseCallsOn },
                  !isOnline ? 'You are now ONLINE for house calls!' : 'You are now OFFLINE.'
                )
              }
              className={`font-black text-xs uppercase ${
                isOnline ? 'bg-emerald-500 hover:bg-emerald-400 text-black' : 'bg-zinc-800 hover:bg-zinc-700 text-white'
              }`}
            >
              <Power className="w-3.5 h-3.5 mr-1.5" />
              {isOnline ? 'ONLINE' : 'GO ONLINE'}
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={handlePinMyGps}
              className="border-zinc-700 text-xs"
            >
              <Navigation className="w-3.5 h-3.5 mr-1.5" />
              Update GPS
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-5 space-y-5">
        {statusMsg && <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-2.5 text-xs text-emerald-300">{statusMsg}</div>}
        {errMsg && <div className="rounded-lg border border-red-500/40 bg-red-950/30 p-2.5 text-xs text-red-300">{errMsg}</div>}

        {/* Wallet Mini-Summary */}
        <div className="grid grid-cols-3 gap-3 text-xs font-mono">
          <div className="rounded-xl border border-zinc-800 bg-black/50 p-3">
            <div className="text-zinc-500 flex items-center gap-1"><Wallet className="w-3 h-3" /> Wallet</div>
            <div className="text-lg font-black text-emerald-400 mt-1">R {wallet.totalAvailable.toFixed(0)}</div>
          </div>
          <div className="rounded-xl border border-zinc-800 bg-black/50 p-3">
            <div className="text-zinc-500">Travel Earned</div>
            <div className="text-lg font-black text-amber-400 mt-1">R {wallet.totalTravelEarned.toFixed(0)}</div>
          </div>
          <div className="rounded-xl border border-zinc-800 bg-black/50 p-3">
            <div className="text-zinc-500">5% Fees</div>
            <div className="text-lg font-black text-zinc-300 mt-1">R {wallet.totalPlatformFees.toFixed(0)}</div>
          </div>
        </div>

        {/* Travel Pricing Config */}
        <div className="grid grid-cols-3 gap-3 items-end">
          <div className="space-y-1">
            <Label className="text-[10px] font-mono uppercase text-zinc-400">Base Call-Out (R)</Label>
            <Input value={baseFee} onChange={(e) => setBaseFee(e.target.value)} type="number" min="0" className="bg-black border-zinc-800 text-xs font-mono" />
          </div>
          <div className="space-y-1">
            <Label className="text-[10px] font-mono uppercase text-zinc-400">Rate / km (R)</Label>
            <Input value={perKm} onChange={(e) => setPerKm(e.target.value)} type="number" min="0" className="bg-black border-zinc-800 text-xs font-mono" />
          </div>
          <div className="space-y-1">
            <Label className="text-[10px] font-mono uppercase text-zinc-400">Radius (km)</Label>
            <Input value={radiusKm} onChange={(e) => setRadiusKm(e.target.value)} type="number" min="1" className="bg-black border-zinc-800 text-xs font-mono" />
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          disabled={saving}
          onClick={() =>
            patchPresence(
              {
                travelBaseFee: parseFloat(baseFee) || 0,
                travelRatePerKm: parseFloat(perKm) || 0,
                serviceRadiusKm: parseFloat(radiusKm) || 15,
              },
              'Travel pricing saved!'
            )
          }
          className="bg-amber-500 hover:bg-amber-400 text-black font-bold text-xs"
        >
          {saving ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : null}
          Save Travel Rates
        </Button>

        {/* Incoming Offers (45s cascade) */}
        {offers.length > 0 && (
          <div className="space-y-3 pt-2 border-t border-zinc-900">
            <div className="text-xs font-mono uppercase text-amber-400 font-bold">Incoming Offers</div>
            {offers.map((job) => (
              <div key={job.id} className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 space-y-2.5">
                <div className="flex justify-between items-start text-xs">
                  <div>
                    <div className="font-bold text-white text-sm">{job.customer_name} • {job.service_name}</div>
                    <div className="text-zinc-300 flex items-center gap-1 mt-0.5"><MapPin className="w-3 h-3" /> {job.client_address} ({job.distance_km} km)</div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-amber-400 font-black text-base">R {Number(job.barber_payout).toFixed(0)}</div>
                    <div className="text-[10px] text-zinc-300">incl. R{Number(job.travel_fee).toFixed(0)} travel</div>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    onClick={() => handleJobAction(job.id, 'accept')}
                    className="flex-1 bg-emerald-500 hover:bg-emerald-400 text-black font-black text-xs"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 mr-1" /> Accept Job
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => handleJobAction(job.id, 'skip')}
                    className="border-zinc-700 text-xs"
                  >
                    <XCircle className="w-3.5 h-3.5 mr-1" /> Skip
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Active Accepted Jobs + 4-Digit PIN Pad */}
        {activeJobs.length > 0 && (
          <div className="space-y-3 pt-2 border-t border-zinc-900">
            <div className="text-xs font-mono uppercase text-emerald-400 font-bold">Active House Calls</div>
            {activeJobs.map((job) => (
              <div key={job.id} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3">
                <div className="flex justify-between items-start text-xs">
                  <div>
                    <div className="font-bold text-white">{job.request_number} • {job.customer_name}</div>
                    <div className="text-zinc-400">{job.service_name} • {job.client_address}</div>
                    <a
                      href={`https://www.google.com/maps/dir/?api=1&destination=${job.client_lat},${job.client_lng}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sky-400 hover:underline font-mono inline-block mt-1"
                    >
                      Open Turn-by-Turn Maps →
                    </a>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-emerald-400 font-bold">R {Number(job.barber_payout).toFixed(0)}</div>
                    <div className="text-[10px] uppercase text-zinc-400">{job.status}</div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {job.status === 'accepted' && (
                    <Button size="sm" onClick={() => handleJobAction(job.id, 'en_route')} className="bg-sky-500 hover:bg-sky-400 text-black font-bold text-xs">
                      I&apos;m On My Way
                    </Button>
                  )}
                  {['accepted', 'en_route'].includes(job.status) && (
                    <Button size="sm" onClick={() => handleJobAction(job.id, 'arrived')} className="bg-amber-500 hover:bg-amber-400 text-black font-bold text-xs">
                      I&apos;ve Arrived
                    </Button>
                  )}
                </div>

                {/* 4-Digit Arrival PIN Verification */}
                <div className="flex gap-2 items-center pt-1">
                  <div className="relative flex-1">
                    <KeyRound className="w-3.5 h-3.5 absolute left-3 top-2.5 text-zinc-500" />
                    <Input
                      maxLength={4}
                      placeholder="Client 4-digit PIN"
                      value={pinInputs[job.id] || ''}
                      onChange={(e) => setPinInputs((prev) => ({ ...prev, [job.id]: e.target.value }))}
                      className="pl-8 bg-black border-zinc-800 text-xs font-mono tracking-widest"
                    />
                  </div>
                  <Button
                    size="sm"
                    onClick={() => handleJobAction(job.id, 'verify_pin', { pin: pinInputs[job.id] || '' })}
                    className="bg-emerald-500 hover:bg-emerald-400 text-black font-black text-xs"
                  >
                    Verify &amp; Complete
                  </Button>
                </div>

                {!job.barber_rating_of_client && (
                  <div className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-400">
                    <Star className="w-3 h-3 text-amber-400" /> Rate client:
                    {[5, 4, 3, 2, 1].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => handleJobAction(job.id, 'rate_client', { rating: n })}
                        className="px-1.5 py-0.5 rounded border border-zinc-700 hover:border-amber-400 hover:text-amber-300"
                      >
                        {n}★
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
