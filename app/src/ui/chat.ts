// app/src/ui/chat.ts
// The chat pane: the messages of the agent chat rooms (`pve chat`, projects/<id>/out/chat/<room>.jsonl), read-only.
// Bodies are markdown. Raw HTML shows as text and an image shows as its alt text (no media). The pane polls the room
// while it is open.
import { Marked } from 'marked';
import { apiJson } from './api';

/** One message of a room (packages/cli/src/chat.ts ChatMsg). */
interface ChatMsg {
  seq: number;
  ts: string;
  from: string;
  to?: string;
  body: string;
  files?: string[];
  needsHuman?: boolean;
}

const POLL_MS = 2000;
const STORAGE_OPEN = 'pve.studio.chat';
const STORAGE_ROOM = 'pve.studio.chat.room';
/** A list scrolled this close to its end follows new messages. */
const FOLLOW_PX = 48;
/** The number of sender colours (`--chat-1` .. `--chat-6` in styles/tokens.css). */
const TONES = 6;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    image: ({ text, href }) => `<span class="nle-chat-media">[image: ${escapeHtml(text || href)}]</span>`,
  },
});

export class ChatPanel {
  private pane = document.getElementById('chat-pane')!;
  private list = document.getElementById('chat-list')!;
  private select = document.getElementById('chat-room') as HTMLSelectElement;
  private countEl = document.getElementById('chat-count')!;
  private pathEl = document.getElementById('chat-path')!;
  private menuBtn = document.getElementById('menu-chat');
  private enabled = false;
  private room = localStorage.getItem(STORAGE_ROOM) ?? 'main';
  private dir = '';
  /** The seq of the last message shown. */
  private last = 0;
  private shown = 0;
  /** Sender -> tone 1..TONES, in the order the senders first speak in the room. */
  private tones = new Map<string, number>();
  private timer = 0;
  private busy = false;

  constructor(private projectId: string) {
    document.getElementById('chat-close')?.addEventListener('click', () => this.setEnabled(false));
    // a room that an agent opened since the pane loaded shows up when the list opens
    this.select.addEventListener('pointerdown', () => void this.loadRooms());
    this.select.addEventListener('change', () => {
      this.room = this.select.value;
      localStorage.setItem(STORAGE_ROOM, this.room);
      this.clear();
      void this.poll();
    });
    this.setEnabled(localStorage.getItem(STORAGE_OPEN) === 'true');
  }

  toggle() {
    this.setEnabled(!this.enabled);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.pane.classList.toggle('sw-hidden', !on);
    this.menuBtn?.setAttribute('aria-pressed', String(on));
    localStorage.setItem(STORAGE_OPEN, String(on));
    clearInterval(this.timer);
    if (!on) return;
    this.timer = window.setInterval(() => void this.poll(), POLL_MS);
    void this.loadRooms().then(() => this.poll());
  }

  private async loadRooms() {
    try {
      const r = await apiJson<{ rooms: string[]; dir: string }>(this.projectId, 'chat');
      this.dir = r.dir;
      if (!r.rooms.includes(this.room) && r.rooms.length) this.room = r.rooms[0]!;
      const rooms = r.rooms.length ? r.rooms : [this.room];
      if (rooms.join('\n') !== [...this.select.options].map((o) => o.value).join('\n')) {
        this.select.replaceChildren(...rooms.map((name) => new Option(name, name)));
      }
      this.select.value = this.room;
      this.pathEl.textContent = `${this.dir}/${this.room}.jsonl`;
    } catch (e) {
      this.pathEl.textContent = `chat: ${(e as Error).message}`;
    }
  }

  private clear() {
    this.last = 0;
    this.shown = 0;
    this.tones.clear();
    this.list.replaceChildren();
    this.pathEl.textContent = `${this.dir}/${this.room}.jsonl`;
  }

  private async poll() {
    if (this.busy || !this.enabled) return;
    this.busy = true;
    try {
      const room = this.room;
      const r = await apiJson<{ messages: ChatMsg[]; last: number }>(this.projectId, `chat/${encodeURIComponent(room)}?after=${this.last}`);
      if (room !== this.room) return;
      if (r.last < this.last) {
        // the room was cleared: show it again from the start
        this.clear();
        return;
      }
      if (r.messages.length) {
        const follow = this.shown === 0 || this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < FOLLOW_PX;
        if (this.shown === 0) this.list.replaceChildren();
        const items = r.messages.map((m) => this.message(m));
        this.list.append(...items);
        // a body taller than the folded height gets a toggle (measured once it is in the layout)
        for (const el of items) this.fold(el);
        this.last = r.last;
        this.shown += r.messages.length;
        if (follow) this.list.scrollTop = this.list.scrollHeight;
      }
      this.countEl.textContent = `${this.shown} msg`;
      if (!this.shown) this.list.replaceChildren(Object.assign(document.createElement('p'), { className: 'nle-chat-empty', textContent: `No messages in room '${room}'. Agents write here with pve chat send.` }));
    } catch (e) {
      this.countEl.textContent = `error: ${(e as Error).message}`;
    } finally {
      this.busy = false;
    }
  }

  private message(m: ChatMsg): HTMLElement {
    const el = document.createElement('article');
    el.className = 'nle-chat-msg';
    el.toggleAttribute('data-human', m.needsHuman === true);
    if (!this.tones.has(m.from)) this.tones.set(m.from, (this.tones.size % TONES) + 1);
    el.dataset.tone = String(this.tones.get(m.from));
    const head = document.createElement('header');
    head.className = 'nle-chat-head';
    const seq = Object.assign(document.createElement('span'), { className: 'nle-chat-seq', textContent: `#${m.seq}` });
    const who = document.createElement('span');
    who.className = 'nle-chat-who';
    who.append(Object.assign(document.createElement('span'), { className: 'nle-chat-from', textContent: m.from }), ` → ${m.to ?? '*'}`);
    const when = new Date(m.ts);
    const time = Object.assign(document.createElement('time'), {
      className: 'nle-chat-time',
      dateTime: m.ts,
      title: m.ts,
      textContent: when.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    });
    head.append(seq, who);
    if (m.needsHuman) head.append(Object.assign(document.createElement('span'), { className: 'daw-chip daw-chip--warn', textContent: 'NEEDS HUMAN' }));
    head.append(time);
    el.append(head);
    if (m.files?.length) {
      const files = document.createElement('div');
      files.className = 'nle-chat-files';
      files.append(...m.files.map((f) => Object.assign(document.createElement('code'), { textContent: f })));
      el.append(files);
    }
    const body = document.createElement('div');
    body.className = 'nle-chat-body';
    body.innerHTML = md.parse(m.body, { async: false });
    for (const a of body.querySelectorAll('a')) {
      if (!/^(https?:|mailto:|#)/i.test(a.getAttribute('href') ?? '')) a.removeAttribute('href');
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    el.append(body);
    return el;
  }

  private fold(el: HTMLElement) {
    const body = el.querySelector<HTMLElement>('.nle-chat-body')!;
    if (body.scrollHeight <= body.clientHeight + 1) return;
    const btn = Object.assign(document.createElement('button'), { className: 'win-button ds-btn-xs nle-chat-more', type: 'button', textContent: 'Show more' });
    btn.addEventListener('click', () => {
      const open = el.toggleAttribute('data-open');
      btn.textContent = open ? 'Show less' : 'Show more';
      if (!open) el.scrollIntoView({ block: 'nearest' });
    });
    el.append(btn);
  }
}
