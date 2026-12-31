import test from 'node:test';
import assert from 'node:assert/strict';
import { UserRole } from '../../../shared/src/types';
import { TemporarySupportChat } from './support-chat.service';

const player = { id: 'player-1', username: 'player', role: UserRole.PLAYER, parentId: 'admin-1' };
const admin = { id: 'admin-1', username: 'admin', role: UserRole.ADMIN, parentId: null };

test('keeps player messages available to assigned admin until resolved', () => {
  const chat = new TemporarySupportChat();
  const thread = chat.sendFromPlayer(player, 'Please help with deposit');
  assert.equal(chat.listFor(admin).length, 1);
  assert.equal(chat.listFor(admin)[0].messages[0].text, 'Please help with deposit');
  chat.replyFromAdmin(admin, thread.id, 'We are checking');
  assert.equal(chat.listFor(player)[0].messages.length, 2);
  chat.resolveFromAdmin(admin, thread.id);
  assert.equal(chat.listFor(player).length, 0);
  assert.equal(chat.listFor(admin).length, 0);
});

test('does not expose another admin or player thread', () => {
  const chat = new TemporarySupportChat();
  chat.sendFromPlayer(player, 'Private message');
  assert.equal(chat.listFor({ ...admin, id: 'admin-2' }).length, 0);
  assert.throws(() => chat.replyFromAdmin({ ...admin, id: 'admin-2' }, 'missing', 'reply'));
});

test('rejects blank and oversized messages', () => {
  const chat = new TemporarySupportChat();
  assert.throws(() => chat.sendFromPlayer(player, '   '));
  assert.throws(() => chat.sendFromPlayer(player, 'x'.repeat(2001)));
});
