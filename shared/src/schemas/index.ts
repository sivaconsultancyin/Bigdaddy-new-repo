import { z } from 'zod';
import { UserRole } from '../types';

export const loginSchema = z.object({
  username: z.string().min(3).max(30),
  password: z.string().min(6),
});

export const createUserSchema = z.object({
  username: z.string().min(3).max(30).regex(/^[a-zA-Z0-9_]+$/, 'Alphanumeric and underscores only'),
  email: z.string().email(),
  password: z.string().min(6),
  role: z.nativeEnum(UserRole),
  initialTokens: z.string().regex(/^\d+$/).optional().default('0'),
});

export const referralRegisterSchema = z.object({
  username: z.string().min(3).max(30).regex(/^[a-zA-Z0-9_]+$/, 'Alphanumeric and underscores only'),
  email: z.string().email(),
  password: z.string().min(6),
  referralCode: z.string().min(4).max(20),
});

export const tokenRequestSchema = z.object({
  amount: z.string().regex(/^[1-9]\d*$/, 'Amount must be a positive integer'),
  note: z.string().max(500).optional(),
  proofScreenshot: z.string().optional(),
});

export const approveTokenRequestSchema = z.object({
  decisionNote: z.string().max(200).optional(),
});

export const rejectTokenRequestSchema = z.object({
  decisionNote: z.string().max(200).optional(),
});

export const createWithdrawalSchema = z
  .object({
    amount: z.string().trim().regex(/^(?=.*[1-9])(?:0|[1-9]\d{0,14})(?:\.\d{1,2})?$/, 'Amount must be positive with at most 2 decimal places'),
    upiNumber: z
      .string()
      .trim()
      .regex(/^\d{10,15}$/, 'UPI number must be 10 to 15 digits')
      .optional(),
    upiId: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/, 'Enter a valid UPI ID (e.g. name@oksbi)')
      .optional(),
    qrCodeImage: z
      .string()
      .max(7_000_000, 'QR image is too large (max 5MB)')
      .regex(
        /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/,
        'QR code must be a valid PNG, JPG, WebP, or GIF image'
      )
      .optional(),
    note: z.string().trim().max(300).optional(),
  })
  .refine((data) => Boolean(data.upiNumber || data.upiId || data.qrCodeImage), {
    message: 'Provide at least one payout method: UPI number, UPI ID, or QR code image',
  });

export const withdrawalDecisionSchema = z.object({
  decisionNote: z.string().trim().max(200).optional(),
});

export const allocatePoolSchema = z.object({
  gameId: z.string(),
  amount: z.string().regex(/^[1-9]\d*$/, 'Amount must be a positive integer'),
});

export const directTransferSchema = z.object({
  recipientId: z.string(),
  amount: z.string().regex(/^[1-9]\d*$/, 'Amount must be a positive integer'),
  note: z.string().max(200).optional(),
});

export const updatePaymentDetailsSchema = z.object({
  upiId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/, 'Enter a valid UPI ID (e.g. name@oksbi)')
    .optional(),
  upiQrCode: z
    .string()
    .trim()
    .max(7_000_000, 'QR image is too large (max 5MB)')
    .refine(
      (val) =>
        val === '' ||
        /^https:\/\/[^\s]+$/i.test(val) ||
        /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(val),
      'QR code must be an HTTPS URL or valid PNG/JPG/WebP/GIF base64 image'
    )
    .optional(),
  paymentAccountName: z.string().trim().min(2).max(80).optional(),
});

export const aviatorBetSchema = z.object({
  amount: z.string().regex(/^(?=.*[1-9])(?:0|[1-9]\d*)(?:\.\d{1,2})?$/, 'Bet amount must be a positive amount with up to 2 decimal places'),
  autoCashoutMultiplier: z.number().min(1.01).max(1000).nullable().optional(),
});

export const aviatorCashoutSchema = z.object({
  betId: z.string(),
});

export const rouletteBetItemSchema = z.object({
  id: z.string().optional(),
  type: z.enum([
    'straight',
    'split',
    'street',
    'corner',
    'line',
  ]),
  numbers: z.array(z.number().int().min(0).max(36)),
  amount: z.string().regex(/^[1-9]\d*$/, 'Bet amount must be a positive integer'),
});

export const rouletteSpinSchema = z.object({
  bets: z.array(rouletteBetItemSchema).min(1, 'At least one bet must be placed'),
});

export const roulettePlaceBetSchema = rouletteSpinSchema;
