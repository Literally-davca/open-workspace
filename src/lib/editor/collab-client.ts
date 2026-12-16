/**
 * Client half of realtime co-editing: the classic OT client state machine
 * (one outstanding op awaiting the hub's ack, further local edits composed
 * into a buffer) over the ops in collab-ops.ts.
 *
 * The hub sequences every op; this client keeps the local document string
 * converged with the room by transforming its unacked ops against remote
 * ops as they arrive. While the socket is down, local edits keep composing
 * into the buffer (the offline queue); on reconnect the editor asks the hub
 * for the ops missed since `seq`, feeds them through receiveRemote(), and
 * then calls resendOutstanding() — the hub dedupes by opId, so an op whose
 * ack was lost in the disconnect is not sequenced twice.
 */

import {
	applyCollabOp,
	composeCollabOps,
	diffText,
	isEmptyCollabOp,
	transformCollabPair,
	type CollabOp,
} from "./collab-ops";

export type CollabClientMessage =
	| { type: "op"; opId: string; clientKey: string; baseSeq: number; op: CollabOp }
	| { type: "sync"; sinceSeq: number };

export type CollabDocClientOptions = {
	/** Send a protocol message; return false when the socket is down. */
	send: (message: CollabClientMessage) => boolean;
	/** Local document changed because of a remote op / ack re-apply / reset. */
	onRemoteDoc: (doc: string, op: CollabOp) => void;
	/** A remote op could not be applied in order; editor should resync. */
	onGap?: (expectedSeq: number, gotSeq: number) => void;
};

export class CollabDocClient {
	/** Stable per editor mount; the hub dedupes resent ops by (clientKey, opId). */
	readonly clientKey: string;
	private readonly options: CollabDocClientOptions;
	private doc: string | null = null;
	private seq = 0;
	private epoch: string | null = null;
	private outstanding: { opId: string; op: CollabOp } | null = null;
	private buffer: CollabOp | null = null;
	private counter = 0;
	private connected = false;

	constructor(options: CollabDocClientOptions, clientKey?: string) {
		this.options = options;
		this.clientKey = clientKey ?? `k_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
	}

	get document(): string | null {
		return this.doc;
	}

	get currentSeq(): number {
		return this.seq;
	}

	get currentEpoch(): string | null {
		return this.epoch;
	}

	get isInitialized(): boolean {
		return this.doc !== null;
	}

	/** True while local edits have not been sequenced by the hub yet. */
	get hasPending(): boolean {
		return this.outstanding !== null || this.buffer !== null;
	}

	/**
	 * Adopt a document state (initial load, room state from the hub, or a
	 * reset). Pending local ops are dropped — callers only reset when clean
	 * or after the user chose to discard.
	 */
	init(doc: string, seq: number, epoch: string | null): void {
		this.doc = doc;
		this.seq = seq;
		this.epoch = epoch;
		this.outstanding = null;
		this.buffer = null;
	}

	setConnected(connected: boolean): void {
		this.connected = connected;
	}

	/**
	 * Record a local edit. `op` is the editor-computed diff (cells/snapshot
	 * for Sheets); when omitted a text splice diff is derived. Returns the
	 * op that was queued, or null for a no-op edit.
	 */
	localEdit(nextDoc: string, op?: CollabOp | null): CollabOp | null {
		if (this.doc === null) {
			this.doc = nextDoc;
			return null;
		}
		const effective = op === undefined ? diffText(this.doc, nextDoc) : op;
		this.doc = nextDoc;
		if (!effective || isEmptyCollabOp(effective)) return null;
		if (!this.outstanding && !this.buffer && this.connected) {
			this.outstanding = { opId: this.nextOpId(), op: effective };
			if (!this.sendOutstanding()) {
				// Socket died between the connected flag and the send: keep the
				// op outstanding; resendOutstanding() runs after reconnect sync.
			}
		} else if (this.buffer) {
			this.buffer = composeCollabOps(this.buffer, effective);
		} else {
			this.buffer = effective;
		}
		return effective;
	}

	/** A remote op sequenced by the hub. Returns false on a seq gap. */
	receiveRemote(seq: number, op: CollabOp): boolean {
		if (this.doc === null) return false;
		if (seq <= this.seq) return true; // duplicate delivery
		if (seq !== this.seq + 1) {
			this.options.onGap?.(this.seq + 1, seq);
			return false;
		}
		let remote = op;
		if (this.outstanding) {
			const [outstanding, transformed] = transformCollabPair(this.outstanding.op, remote);
			this.outstanding = { ...this.outstanding, op: outstanding };
			remote = transformed;
		}
		if (this.buffer) {
			const [buffer, transformed] = transformCollabPair(this.buffer, remote);
			this.buffer = isEmptyCollabOp(buffer) ? null : buffer;
			remote = transformed;
		}
		this.doc = applyCollabOp(this.doc, remote);
		this.seq = seq;
		this.options.onRemoteDoc(this.doc, remote);
		return true;
	}

	/**
	 * The hub sequenced our outstanding op at `seq`. For cell ops the acked
	 * cells are re-applied (minus any the buffer has since overwritten):
	 * a remote op sequenced before ours may have overwritten the same cell
	 * locally, but server order says ours wins.
	 */
	receiveAck(seq: number, opId: string): void {
		if (!this.outstanding || this.outstanding.opId !== opId) {
			if (seq > this.seq) this.seq = seq;
			return;
		}
		const acked = this.outstanding.op;
		this.outstanding = null;
		this.seq = Math.max(this.seq, seq);
		if (acked.kind === "cells" && this.doc !== null) {
			const bufferedKeys = new Set(
				this.buffer?.kind === "cells"
					? this.buffer.cells.map((c) => `${c.sheet}:${c.row}:${c.col}`)
					: [],
			);
			const reapply = acked.cells.filter((c) => !bufferedKeys.has(`${c.sheet}:${c.row}:${c.col}`));
			if (reapply.length > 0) {
				const next = applyCollabOp(this.doc, { kind: "cells", cells: reapply });
				if (next !== this.doc) {
					this.doc = next;
					this.options.onRemoteDoc(this.doc, { kind: "cells", cells: reapply });
				}
			}
		}
		this.flushBuffer();
	}

	/**
	 * Catch-up batch after reconnect. Entries carrying our own opId are acks
	 * (the op was sequenced before the disconnect, its ack was lost).
	 */
	receiveSyncOps(entries: { seq: number; op: CollabOp; opId?: string }[]): void {
		for (const entry of entries) {
			if (entry.opId && this.outstanding?.opId === entry.opId) {
				this.receiveAck(entry.seq, entry.opId);
			} else {
				this.receiveRemote(entry.seq, entry.op);
			}
		}
	}

	/** Ask the hub for ops missed since our seq (after reconnect). */
	requestSync(): void {
		this.options.send({ type: "sync", sinceSeq: this.seq });
	}

	/**
	 * After reconnect + catch-up: resend the outstanding op (hub dedupes by
	 * opId) or promote the offline buffer.
	 */
	resendOutstanding(): void {
		if (this.outstanding) {
			this.sendOutstanding();
		} else {
			this.flushBuffer();
		}
	}

	private nextOpId(): string {
		this.counter += 1;
		return `${this.clientKey}:${this.counter}`;
	}

	private sendOutstanding(): boolean {
		if (!this.outstanding) return true;
		return this.options.send({
			type: "op",
			opId: this.outstanding.opId,
			clientKey: this.clientKey,
			baseSeq: this.seq,
			op: this.outstanding.op,
		});
	}

	private flushBuffer(): void {
		if (this.outstanding || !this.buffer || !this.connected) return;
		const op = this.buffer;
		this.buffer = null;
		if (isEmptyCollabOp(op)) return;
		this.outstanding = { opId: this.nextOpId(), op };
		this.sendOutstanding();
	}
}
