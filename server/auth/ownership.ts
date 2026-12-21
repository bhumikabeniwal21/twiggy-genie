import type { PrismaClient } from '@prisma/client';

export class ResourceForbiddenError extends Error {
  public readonly code = 'FORBIDDEN' as const;

  constructor(resource: string) {
    super(`Access denied: you do not own this ${resource}.`);
    this.name = 'ResourceForbiddenError';
  }
}

export class ResourceNotFoundError extends Error {
  public readonly code = 'NOT_FOUND' as const;

  constructor(resource: string) {
    super(`${resource} not found.`);
    this.name = 'ResourceNotFoundError';
  }
}

export function assertSameOwner(
  authenticatedUserId: string,
  ownerUserId: string,
  resourceName: string,
): void {
  if (!authenticatedUserId || authenticatedUserId !== ownerUserId) {
    throw new ResourceForbiddenError(resourceName);
  }
}

export async function assertProfileAccess(
  prisma: PrismaClient,
  authenticatedUserId: string,
  targetUserId: string,
) {
  assertSameOwner(authenticatedUserId, targetUserId, 'profile');
  const profile = await prisma.userProfile.findUnique({ where: { userId: targetUserId } });
  if (!profile) throw new ResourceNotFoundError('profile');
  return profile;
}

export async function assertCartOwnership(
  prisma: PrismaClient,
  authenticatedUserId: string,
  cartId: string,
) {
  const cart = await prisma.cart.findUnique({ where: { id: cartId } });
  if (!cart) throw new ResourceNotFoundError('cart');
  assertSameOwner(authenticatedUserId, cart.userId, 'cart');
  return cart;
}

export async function assertOrderOwnership(
  prisma: PrismaClient,
  authenticatedUserId: string,
  orderId: string,
) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new ResourceNotFoundError('order');
  assertSameOwner(authenticatedUserId, order.userId, 'order');
  return order;
}

export async function assertConfirmationOwnership(
  prisma: PrismaClient,
  authenticatedUserId: string,
  confirmationId: string,
) {
  const confirmation = await prisma.orderConfirmation.findUnique({
    where: { id: confirmationId },
  });
  if (!confirmation) throw new ResourceNotFoundError('order confirmation');
  assertSameOwner(authenticatedUserId, confirmation.userId, 'order confirmation');
  return confirmation;
}

export async function assertChatSessionOwnership(
  prisma: PrismaClient,
  authenticatedUserId: string,
  sessionId: string,
) {
  const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
  if (!session) throw new ResourceNotFoundError('chat session');
  assertSameOwner(authenticatedUserId, session.userId, 'chat session');
  return session;
}

export async function assertChatMessageOwnership(
  prisma: PrismaClient,
  authenticatedUserId: string,
  messageId: string,
) {
  const message = await prisma.chatMessage.findUnique({
    where: { id: messageId },
    include: { session: { select: { userId: true } } },
  });
  if (!message) throw new ResourceNotFoundError('chat message');
  assertSameOwner(authenticatedUserId, message.session.userId, 'chat message');
  return message;
}
