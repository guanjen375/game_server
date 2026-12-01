// Two-seat observation and policy layout from domdomegg/splendor, MIT (see credits.txt).
(function (root) {
    'use strict';
    const node = typeof module === 'object' && module.exports;
    const S = node ? require('./splendor.js') : root.Splendor;
    const width = 512, inputs = 267, outputs = 77;

    function observation(state) {
        if (state.players.length !== 2) throw new RangeError('The trained policy plays two-seat games');
        const out = [];
        function appendCard(id) {
            const card = S.cards[id];
            if (!card) { out.push(...Array(12).fill(0)); return; }
            out.push(1, card.points / 5, ...S.colors.map(c => Number(c === card.color)), ...card.cost.map(n => n / 7));
        }
        state.market.flat().forEach(appendCard);
        out.push(...state.decks.map(d => d.length / 40), ...state.bank.map(n => n / 7));
        out.push(...S.nobles.map(n => Number(state.nobles.includes(n.id))));
        out.push(...['play', 'discard', 'noble'].map(phase => Number(state.phase === phase)));
        out.push(Math.min(1.5, Math.floor(state.turn / 2) / 60));
        for (const offset of [0, 1]) {
            const p = state.players[(S.seat(state) + offset) % 2];
            out.push(...p.tokens.map(n => n / 10), ...p.bonuses.map(n => n / 7), p.points / 15);
            for (let i = 0; i < 3; i++) {
                const r = p.reserved[i];
                appendCard(r && (offset === 0 || !r.blind) ? r.id : null);
            }
            out.push(p.owned.length / 20, p.nobles.length / 5);
        }
        return Float32Array.from(out);
    }

    function fromBuffer(buffer) {
        const data = new Float32Array(buffer);
        const sizes = [width * inputs, width, width * width, width, outputs * width, outputs];
        if (data.length !== S.sum(sizes)) throw new RangeError('Unexpected Splendor weight count');
        let offset = 0;
        const [w1, b1, w2, b2, head, bias] = sizes.map(n => {
            const layer = data.subarray(offset, offset + n);
            offset += n;
            return layer;
        });
        function dot(input, weights, b, row) {
            let value = b[row];
            const start = row * input.length;
            for (let i = 0; i < input.length; i++) value += weights[start + i] * input[i];
            return value;
        }
        return state => {
            const legal = S.legalActions(state);
            if (legal.length <= 1) return legal[0] ?? null;
            const obs = observation(state);
            const first = b1.map((_, i) => Math.max(0, dot(obs, w1, b1, i)));
            const second = b2.map((_, i) => Math.max(0, dot(first, w2, b2, i)));
            let best = null, high = -Infinity;
            for (const action of legal) {
                const score = dot(second, head, bias, action.index);
                if (score > high) { best = action; high = score; }
            }
            return best;
        };
    }

    if (node) module.exports = {observation, fromBuffer};
    else {
        const url = new URL('splendor-policy.bin', document.currentScript.src);
        let pending;
        root.SplendorPolicy = {
            load() {
                if (url.protocol === 'file:') return Promise.resolve(null);
                if (!pending) pending = fetch(url).then(r => {
                    if (!r.ok) throw new Error('Policy unavailable');
                    return r.arrayBuffer();
                }).then(fromBuffer).catch(() => { pending = null; return null; });
                return pending;
            }
        };
    }
})(globalThis);
