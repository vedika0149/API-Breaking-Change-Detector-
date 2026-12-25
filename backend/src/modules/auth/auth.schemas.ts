import { z } from 'zod';

const emailSchema = z.string().trim().toLowerCase().email('Invalid email address').max(254);

export const registerSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1, 'Password is required'),
    name: z.string().trim().min(1, 'Name is required').max(120),
  })
  .strict();

export const verifyEmailSchema = z
  .object({
    token: z.string().trim().min(1, 'Verification token is required').max(256),
  })
  .strict();

export const resendVerificationSchema = z
  .object({
    email: emailSchema,
  })
  .strict();

export const loginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1, 'Password is required').max(256),
  })
  .strict();

export const forgotPasswordSchema = z
  .object({
    email: emailSchema,
  })
  .strict();

export const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(1, 'Reset token is required').max(256),
    newPassword: z.string().min(1, 'New password is required'),
  })
  .strict();

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(256),
    newPassword: z.string().min(1, 'New password is required'),
  })
  .strict();
