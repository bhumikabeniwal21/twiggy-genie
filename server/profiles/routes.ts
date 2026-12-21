import { Router, type Response } from 'express';
import { Prisma } from '@prisma/client';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.ts';
import { getPrismaClient } from '../db/client.ts';
import {
  profilePatchSchema,
  serializeUserProfile,
} from './validation.ts';

export const profileRouter = Router();

profileRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const prisma = getPrismaClient();
    const user = await prisma.user.findUnique({
      where: { id: req.userId! },
      select: {
        id: true,
        email: true,
        fullName: true,
        isEvalUser: true,
        profile: {
          select: {
            city: true,
            address: true,
            latitude: true,
            longitude: true,
            dietaryPreference: true,
            allergens: true,
            defaultBudget: true,
          },
        },
      },
    });

    if (!user) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          message: 'User profile not found.',
        },
      });
      return;
    }

    res.status(200).json({
      profile: serializeUserProfile(user),
    });
  } catch (err: unknown) {
    console.error('[profile] GET error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not retrieve user profile.',
      },
    });
  }
});

async function handleProfileUpdate(req: AuthenticatedRequest, res: Response): Promise<void> {
  const parsed = profilePatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Invalid profile update payload.',
        details: parsed.error.flatten(),
      },
    });
    return;
  }

  const data = parsed.data;
  const userId = req.userId!;

  try {
    const prisma = getPrismaClient();
    const updatedUser = await prisma.$transaction(async (tx) => {
      if (data.fullName !== undefined) {
        await tx.user.update({
          where: { id: userId },
          data: { fullName: data.fullName },
        });
      }

      const existingProfile = await tx.userProfile.findUnique({
        where: { userId },
      });

      const nextLatitude =
        data.latitude === undefined
          ? undefined
          : data.latitude === null
            ? null
            : new Prisma.Decimal(data.latitude.toFixed(6));

      const nextLongitude =
        data.longitude === undefined
          ? undefined
          : data.longitude === null
            ? null
            : new Prisma.Decimal(data.longitude.toFixed(6));

      const nextAllergens = data.allergens;
      const existingAllergensSorted = [...(existingProfile?.allergens ?? [])].sort().join('|');
      const nextAllergensSorted =
        nextAllergens !== undefined ? [...nextAllergens].sort().join('|') : existingAllergensSorted;

      const existingLat = existingProfile?.latitude != null ? Number(existingProfile.latitude) : null;
      const existingLng = existingProfile?.longitude != null ? Number(existingProfile.longitude) : null;
      const targetLat = data.latitude === undefined ? existingLat : data.latitude;
      const targetLng = data.longitude === undefined ? existingLng : data.longitude;

      const shouldInvalidateConfirmations =
        !existingProfile ||
        (data.city !== undefined && data.city !== existingProfile.city) ||
        (data.address !== undefined && data.address !== existingProfile.address) ||
        (data.latitude !== undefined && targetLat !== existingLat) ||
        (data.longitude !== undefined && targetLng !== existingLng) ||
        (data.dietaryPreference !== undefined &&
          data.dietaryPreference !== existingProfile.dietaryPreference) ||
        (data.allergens !== undefined && nextAllergensSorted !== existingAllergensSorted) ||
        (data.defaultBudget !== undefined && data.defaultBudget !== existingProfile.defaultBudget);

      if (existingProfile) {
        await tx.userProfile.update({
          where: { userId },
          data: {
            ...(data.city !== undefined ? { city: data.city } : {}),
            ...(data.address !== undefined ? { address: data.address } : {}),
            ...(nextLatitude !== undefined ? { latitude: nextLatitude } : {}),
            ...(nextLongitude !== undefined ? { longitude: nextLongitude } : {}),
            ...(data.dietaryPreference !== undefined
              ? { dietaryPreference: data.dietaryPreference }
              : {}),
            ...(data.allergens !== undefined ? { allergens: data.allergens } : {}),
            ...(data.defaultBudget !== undefined
              ? { defaultBudget: data.defaultBudget }
              : {}),
          },
        });
      } else {
        await tx.userProfile.create({
          data: {
            userId,
            city: data.city ?? 'Bengaluru',
            address: data.address ?? null,
            latitude: nextLatitude ?? null,
            longitude: nextLongitude ?? null,
            dietaryPreference: data.dietaryPreference ?? 'veg',
            allergens: data.allergens ?? [],
            defaultBudget: data.defaultBudget ?? 600,
          },
        });
      }

      if (shouldInvalidateConfirmations) {
        await tx.orderConfirmation.updateMany({
          where: {
            userId,
            consumedAt: null,
            invalidatedAt: null,
          },
          data: {
            invalidatedAt: new Date(),
          },
        });
      }

      return tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          fullName: true,
          isEvalUser: true,
          profile: {
            select: {
              city: true,
              address: true,
              latitude: true,
              longitude: true,
              dietaryPreference: true,
              allergens: true,
              defaultBudget: true,
            },
          },
        },
      });
    });

    res.status(200).json({
      profile: serializeUserProfile(updatedUser),
    });
  } catch (err: unknown) {
    console.error('[profile] PATCH error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Could not update user profile.',
      },
    });
  }
}

profileRouter.patch('/', requireAuth, handleProfileUpdate);
profileRouter.put('/', requireAuth, handleProfileUpdate);
