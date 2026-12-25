import { D50_WHITE, SRGB_TO_XYZ_D50 } from './icc-profiles';

export interface LabColor {
  L: number;
  a: number;
  b: number;
}

export function xyzD50ToLab(X: number, Y: number, Z: number): LabColor {
  const eps = 216 / 24389;
  const kappa = 24389 / 27;
  const f = (t: number): number => (t > eps ? Math.cbrt(t) : (kappa * t + 16) / 116);

  const fx = f(X / D50_WHITE[0]);
  const fy = f(Y / D50_WHITE[1]);
  const fz = f(Z / D50_WHITE[2]);

  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

export function linearSrgbToLabD50(r: number, g: number, b: number): LabColor {
  const m = SRGB_TO_XYZ_D50;
  const X = m[0][0] * r + m[0][1] * g + m[0][2] * b;
  const Y = m[1][0] * r + m[1][1] * g + m[1][2] * b;
  const Z = m[2][0] * r + m[2][1] * g + m[2][2] * b;
  return xyzD50ToLab(X, Y, Z);
}

export function srgb8ToLabD50(r8: number, g8: number, b8: number): LabColor {
  const dec = (v: number): number => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return linearSrgbToLabD50(dec(r8), dec(g8), dec(b8));
}

/**
 * Exact Sharma, Wu, Dalal (2005) CIEDE2000 perceptual color difference formula.
 */
export function deltaE2000(lab1: LabColor, lab2: LabColor): number {
  const { L: L1, a: a1, b: b1 } = lab1;
  const { L: L2, a: a2, b: b2 } = lab2;

  const radToDeg = 180 / Math.PI;
  const degToRad = Math.PI / 180;

  const C1 = Math.sqrt(a1 * a1 + b1 * b1);
  const C2 = Math.sqrt(a2 * a2 + b2 * b2);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + Math.pow(25, 7))));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.sqrt(a1p * a1p + b1 * b1);
  const C2p = Math.sqrt(a2p * a2p + b2 * b2);

  const hp = (ap: number, bp: number): number => {
    if (ap === 0 && bp === 0) return 0;
    const h = Math.atan2(bp, ap) * radToDeg;
    return h >= 0 ? h : h + 360;
  };
  const h1p = hp(a1p, b1);
  const h2p = hp(a2p, b2);

  const dLp = L2 - L1;
  const dCp = C2p - C1p;

  let dhp: number;
  if (C1p * C2p === 0) {
    dhp = 0;
  } else if (Math.abs(h2p - h1p) <= 180) {
    dhp = h2p - h1p;
  } else if (h2p - h1p > 180) {
    dhp = h2p - h1p - 360;
  } else {
    dhp = h2p - h1p + 360;
  }

  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * degToRad);

  const Lbarp = (L1 + L2) / 2;
  const Cbarp = (C1p + C2p) / 2;

  let hbarp: number;
  if (C1p * C2p === 0) {
    hbarp = h1p + h2p;
  } else if (Math.abs(h1p - h2p) <= 180) {
    hbarp = (h1p + h2p) / 2;
  } else if (h1p + h2p < 360) {
    hbarp = (h1p + h2p + 360) / 2;
  } else {
    hbarp = (h1p + h2p - 360) / 2;
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * degToRad) +
    0.24 * Math.cos(2 * hbarp * degToRad) +
    0.32 * Math.cos((3 * hbarp + 6) * degToRad) -
    0.2 * Math.cos((4 * hbarp - 63) * degToRad);

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + Math.pow(25, 7)));

  const Lbarp50Sq = Math.pow(Lbarp - 50, 2);
  const SL = 1 + (0.015 * Lbarp50Sq) / Math.sqrt(20 + Lbarp50Sq);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * degToRad) * RC;

  const termL = dLp / SL;
  const termC = dCp / SC;
  const termH = dHp / SH;

  return Math.sqrt(termL * termL + termC * termC + termH * termH + RT * termC * termH);
}
