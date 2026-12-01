import type { ChatAgent } from '@grid-agent/shared';

/**
 * The chat-view agent, listed first in every agent picker. It is not a CLI:
 * picking it starts an Agent SDK session in the project instead of a terminal.
 */
export const CHAT_VIEW_AGENT: ChatAgent = { id: 'claude-chat', label: 'Claude (chat)', installed: true };
