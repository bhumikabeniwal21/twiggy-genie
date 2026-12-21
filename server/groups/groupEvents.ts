import { EventEmitter } from 'node:events';

export interface GroupStreamEvent {
  type:
    | 'snapshot'
    | 'user_joined'
    | 'user_left'
    | 'cart_updated'
    | 'invite_updated'
    | 'confirmation_invalidated'
    | 'order_placed'
    | 'group_closed';
  groupOrderId: string;
  timestamp: string;
  actorDisplayName?: string;
  summary: string;
}

const emitter = new EventEmitter();
emitter.setMaxListeners(200);

function channelFor(groupOrderId: string): string {
  return `group:${groupOrderId}`;
}

export function emitGroupEvent(event: GroupStreamEvent): void {
  emitter.emit(channelFor(event.groupOrderId), event);
}

export function subscribeToGroupEvents(
  groupOrderId: string,
  handler: (event: GroupStreamEvent) => void,
): () => void {
  const ch = channelFor(groupOrderId);
  emitter.on(ch, handler);
  return () => {
    emitter.off(ch, handler);
  };
}
