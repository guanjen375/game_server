function bigTwoPlay(action, deck) {
    if (!action?.cards) return action;
    const cards = action.cards.map(id => deck.get(id));
    return {...action, cards, combo: BigTwo.classify(cards)};
}

function bigTwoRound(n, deck) {
    return {
        hands: n.hands.map(h => Array.isArray(h) ? h.map(id => deck.get(id)) : Array(h).fill(null)),
        turn: n.turn, winner: n.winner, opening: n.opening, passed: n.passed.slice(), passes: n.passes,
        lastPlay: bigTwoPlay(n.lastPlay, deck), actions: n.actions.map(a => bigTwoPlay(a, deck)),
    };
}

function paiPaiRound(n) {
    const cards = ids => ids.map(id => PaiPai.cardOf(id));
    const play = p => ({...p, card: PaiPai.cardOf(p.card), took: p.took && {...p.took, cards: cards(p.took.cards)}});
    // The existing hint engine compares cards by identity against its deck.
    return Object.assign(Object.create(PaiPai.Round.prototype), {
        hands: n.hands.map(h => Array.isArray(h) ? cards(h) : Array(h).fill(null)),
        picks: n.picks.map((pick, i) => i === 0 && pick != null ? PaiPai.cardOf(pick) : pick),
        rows: n.rows.map(cards), taken: n.taken.map(cards), penalty: n.penalty.slice(), trick: n.trick,
        placed: n.placed, waiting: n.waiting, plays: n.plays.map(play), actions: n.actions.map(play),
    });
}

// These rounds only advance through plays that are already public in the room.
// Render the original table between plays, even if several arrived in one update.
function nextPaiPaiPlay(g, n) {
    const r = g.round;
    if (r.phase === 'choose') {
        const first = r.trick * PaiPai.SEATS;
        const plays = n.trick > r.trick ? n.actions.slice(first, first + PaiPai.SEATS)
            : n.placed < n.plays.length ? n.plays : [];
        if (!plays.length) return 0;
        for (const {seat, card} of plays) {
            const face = PaiPai.cardOf(card);
            r.picks[seat] = face;
            // Only this revealed card is known in an opponent's hand.
            if (seat !== 0) r.hands[seat][0] = face;
        }
        g.reveal();
        return PACE.reveal + 320;
    }
    const placed = n.actions[r.actions.length];
    if (!placed) return 0; // Caught up, possibly waiting for a human to choose a row.
    g.placeNext(placed.row);
    return placed.took ? PACE.take : PACE.place;
}

function nextBigTwoPlay(g, n, deck) {
    const r = g.round;
    const i = r.actions.length;
    // The final live action stays on the table until the next player acts.
    if (i >= n.actions.length || (i + 1 === n.actions.length && n.winner == null)) return 0;
    const a = bigTwoPlay(n.actions[i], deck);
    r.actions.push(a);
    if (a.type === 'play') {
        r.lastPlay = a;
        r.opening = false;
        const played = new Set(a.cards);
        r.hands[a.seat] = a.seat === 0 ? r.hands[0].filter(c => !played.has(c)) : r.hands[a.seat].slice(a.cards.length);
    } else if (a.type === 'pass') {
        r.passed[a.seat] = true;
        r.passes++;
    } else {
        r.passed.fill(false);
        r.passes = 0;
        r.lastPlay = null;
    }
    r.turn = n.actions[i + 1]?.seat ?? n.turn;
    g.tone(a.type === 'play' ? 600 : 240, .08);
    g.render();
    return a.type === 'play' ? 850 : 420;
}

export function pokerTable(g, room) {
    const big = room.game === 'bigtwo';
    const deck = big && new Map(BigTwo.createDeck().map(c => [c.id, c]));
    let latest, timer, settled = false;
    const next = () => { if (!g.presentingPlays) room.next(); };
    g.undoStack = [];
    g.nextRound = next;
    if (big) {
        g.scheduleAI = () => {};
        g.performPlay = (_, cards) => { if (!g.presentingPlays) room.move({cards: cards.map(c => c.id), hint: !!g.hintKey}); };
        g.performPass = () => { if (!g.presentingPlays) room.move({key: 'pass', hint: !!g.hintKey}); };
    } else {
        g.flow = () => {};
        g.settle = () => {}; // The server supplies the result after the final placement.
        g.level = 'normal';
        g.canPick = () => !g.presentingPlays && PaiPaiApp.prototype.canPick.call(g);
        g.choosingRow = () => !g.presentingPlays && PaiPaiApp.prototype.choosingRow.call(g);
        g.playCard = card => { if (!g.modal && g.canPick()) room.move({card: card.id, hint: !!g.hintKey}); };
        g.takeRow = row => {
            if (!g.modal && g.choosingRow()) room.move({key: String(row), hint: g.hintKey === 'row' && g.hintRow === row});
        };
    }

    function present(fresh = false) {
        const view = latest, n = view.native;
        const last = n.actions.at(-1);
        const menuNext = document.querySelector('.room-next');
        // After a long disconnect, resume the live hand instead of replaying old hands.
        if (!fresh && n.actions.length - g.round.actions.length <= (big ? 12 : PaiPai.SEATS * 2)) {
            g.presentingPlays = true;
            const hold = big ? nextBigTwoPlay(g, n, deck) : nextPaiPaiPlay(g, n);
            if (hold) {
                if (menuNext) menuNext.disabled = true;
                timer = setTimeout(() => { timer = null; present(); }, hold);
                return;
            }
        }
        g.presentingPlays = false;
        if (menuNext) menuNext.disabled = false;
        if (!fresh && big && n.actions.length > g.round.actions.length) g.tone(last.type === 'play' ? 600 : 240, .08);
        if (!fresh && !big && n.picks[0] && !g.round.picks[0]) g.tone(560, .08);
        g.round = big ? bigTwoRound(n, deck) : paiPaiRound(n);
        g.round.over = view.over;
        g.roundNumber = view.round;
        g.stats = n.stats;
        g.result = n.result;
        if (!big) {
            g.matchNumber = n.matchNumber;
            g.matchOver = n.matchOver;
            g.tookLast = !!last?.took;
            if (n.waiting !== null) g.message = SHORT[n.waiting] + '的 ' + n.plays[n.placed].card + ' 比四排都小，正在選排。';
            else g.message = last?.took ? SHORT[last.seat] + '收走第 ' + (last.row + 1) + ' 排，罰 ' + last.took.points + ' 分' : '';
        }
        g.render();
        if ((view.over && !settled) || g.modal?.id === 'scoreDialog') g.showScore();
        else if (g.modal?.id === 'recordDialog') {
            if (big) g.renderRoundActions();
            g.renderFullRecord();
        }
        settled = view.over;
    }

    return (view, ctx) => {
        latest = view;
        if (ctx.fresh) {
            clearTimeout(timer);
            timer = null;
            settled = false;
            g.mySeat = ctx.seat;
            g.closeDialog();
            if (!big) {
                g.stageShown = '';
                g.arriving.clear();
                document.getElementById('flyLayer').replaceChildren();
            }
            ctx.names.forEach((name, i) => {
                NAMES[i] = name;
                SHORT[i] = i === 0 ? '您' : name;
                if (!big) TAGS[i] = SHORT[i];
                document.getElementById('panel-' + SEATS[i])?.setAttribute('aria-label', name);
            });
        }
        if (ctx.decisionChanged) {
            g.hintKey = '';
            if (big) {
                const hand = view.native.hands[0];
                g.selected = new Set([...g.selected].filter(id => !ctx.fresh && hand.includes(id)));
            } else {
                g.selected = null;
                g.hintRow = -1;
                g.pickHint = false;
            }
        }
        if (!timer) present(ctx.fresh);
    };
}

export function gongZhuTable(g, room) {
    let latest, collected = 0;
    g.startNextRound = () => { if (g.roundOver) room.next(); };
    g.playCardFromSeat = (_, id, hint) => room.move({card: id, hint});

    // A single room update can include the other humans' plays, several BOTs,
    // a completed trick and the next lead. Each browser presents that public
    // sequence before enabling its next move.
    function present(initial = false) {
        const s = latest.native;
        const complete = s.trickHistory[collected];
        const plays = complete || s.currentTrick;
        const before = g.currentTrick.length;
        const backlog = s.trickHistory.length - collected;
        const count = initial || backlog > 1 ? plays.length : Math.min(before + 1, plays.length);
        const partial = count < plays.length;
        const ended = latest.over && !complete;
        const showResult = ended && !g.roundOver;
        g.roundNumber = latest.round;
        g.roundOver = ended;
        g.roundHistory = s.roundHistory;
        g.currentTurn = s.currentTurn;
        g.isProcessingTrick = !!complete || partial;
        g.trickNumber = complete ? collected + 1 : s.trickNumber;
        g.currentTrick = plays.slice(0, count);
        g.leadSuit = g.currentTrick[0]?.card.suit ?? null;
        g.trickHistory = s.trickHistory.slice(0, collected + (complete && !partial ? 1 : 0));

        if (!initial && count > before) g.sound.playCard();
        for (const {seat, card} of g.currentTrick.slice(before)) g.renderTrickCard(seat, card);
        g.updateHeaderInfo();
        g.renderAllPlayers();
        const next = document.querySelector('.room-next');
        if (next) next.disabled = g.isProcessingTrick;
        if (showResult || !document.getElementById('scoreModal').classList.contains('hidden')) g.openScoreModal();

        if (partial) {
            g.later(present, CARD_PLAY_DELAY_MS);
        } else if (complete) {
            g.later(() => {
                g.animateTrickWinner(g.trickWinner(complete).seat);
                g.later(() => {
                    collected++;
                    g.clearTrickSlots();
                    g.currentTrick = [];
                    present();
                }, TRICK_COLLECT_MS);
            }, TRICK_HOLD_MS);
        }
    }

    return (view, ctx) => {
        latest = view;
        if (ctx.fresh) {
            g.cancelTimers();
            g.clearTrickSlots();
            g.closeScoreModal();
            g.currentTrick = [];
            g.roundOver = false;
            g.isProcessingTrick = false;
            collected = view.native.trickHistory.length;
        }
        if (ctx.decisionChanged) g.hintCardId = null;
        g.SEAT_ORDER.forEach((s, i) => {
            const p = view.native.players[i], name = ctx.names[i];
            Object.assign(g.PLAYERS[s], p, {
                hand: i === 0 ? p.hand : Array(p.hand).fill(null), name, label: i === 0 ? '您' : name,
                isAI: ctx.seats[(ctx.seat + i) % ctx.seats.length] === 'bot',
            });
            if (ctx.fresh && i) {
                const panel = document.getElementById('panel-' + s);
                const heading = panel.querySelector('.gz-seat-head strong');
                panel.setAttribute('aria-label', name);
                heading.textContent = heading.title = name;
                document.getElementById('turn-badge-' + s).textContent = '出牌中';
            }
        });
        if (!g.isProcessingTrick) present(ctx.fresh);
    };
}
