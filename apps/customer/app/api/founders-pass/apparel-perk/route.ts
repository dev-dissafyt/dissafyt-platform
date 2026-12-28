import { NextRequest, NextResponse } from 'next/server';
import { AuthService, FounderPassService } from '@dissafyt/api';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/founders-pass/apparel-perk
 * Checks whether the signed-in user or provided email holds an active Annual Cut Pass
 * with remaining discounted clothing pieces.
 * (Actual discount is always recomputed authoritatively inside OrderService.createOrder.)
 */
export async function GET(request: NextRequest) {
  try {
    const authHeader = request.headers.get('Authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;
    const authCtx = token ? await AuthService.verifyToken(token) : null;

    const queryEmail = (request.nextUrl.searchParams.get('email') || '').trim().toLowerCase();
    const email = queryEmail || (authCtx?.email || '').toLowerCase() || undefined;
    const userId = authCtx?.userId || undefined;

    if (!userId && !email) {
      return NextResponse.json({
        eligible: false,
        discountPct: 0,
        maxItems: 0,
        usedItems: 0,
        remainingItems: 0,
      });
    }

    const perk = await FounderPassService.getActiveAnnualPassDiscountPerk({ userId, email });
    return NextResponse.json(perk);
  } catch (err: any) {
    console.error('[ApparelPerk] Lookup failed:', err);
    return NextResponse.json({
      eligible: false,
      discountPct: 0,
      maxItems: 0,
      usedItems: 0,
      remainingItems: 0,
    });
  }
}
