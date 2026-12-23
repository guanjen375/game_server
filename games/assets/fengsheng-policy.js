// Features observable when a BOT chooses an address or plays a swap from a private hand.
(() => {
    'use strict';
    const factions = ['潛伏戰線', '軍情處', '打醬油'];
    const colors = ['紅', '藍', '黑'];
    const rosters = [];
    function deal(ranks, remaining) {
        if (ranks.length === 8) {
            rosters.push({ ranks, roles: ranks.map(i => factions[i]) });
            return;
        }
        for (let s = 0; s < 3; s++) if (remaining[s]) {
            remaining[s]--;
            deal([...ranks, s], remaining);
            remaining[s]++;
        }
    }
    deal([], [3, 3, 2]);

    function handContext(game, actor, target, action, handSize, oldColor) {
        const side = factions.indexOf(actor.role);
        const teamSoy = game.soyTeam && side === 2;
        const balance = teamSoy ? game.soyIntelGain(target, '藍') - game.soyIntelGain(target, '紅') : 0;
        const anchor = teamSoy ? Number(balance > 0) : side === 2 ? Number(game.intelCount(target, '藍') > game.intelCount(target, '紅')) : side;
        const index = color => color === '黑' ? 2 : Number(color !== colors[anchor]);
        const odds = game.roleProbs(actor)[target.i];
        const likely = factions.findIndex(r => odds[r] >= 0.58);
        const relation = actor.i === target.i ? 'self' : likely < 0 ? '?' :
            game.rulesVersion >= 82 && side === 2 ? (likely === 2 ? 'ind' : 'opp') :
            game.soyTeam ? (likely === side ? 'ally' : 'opp') : likely === 2 ? 'ind' : likely === anchor ? 'ally' : 'opp';
        const origin = action + (side === 2 && !teamSoy ? '/I' : '/F');
        const keys = [origin, relation];
        if (action === 'swap') keys.push(oldColor ? String(index(oldColor)) : '?');
        keys.push(handSize < 2 ? '1' : handSize <= 3 ? '2-3' : '4+');
        keys.push(String(game.intelCount(target, colors[anchor]) === 2 ? 1 : 0) +
            Number(game.intelCount(target, colors[1 - anchor]) === 2) + Number(game.intelCount(target, '黑') === 2));
        return { keys, index, symmetric: teamSoy && balance === 0 };
    }

    // The four outcomes are the two true colors, black, and choosing another address/action.
    // Back off sparse measurements to shorter contexts, starting from a symmetric prior.
    function handRates(counts, context) {
        let rates = [0.25, 0.25, 0.25, 0.25], prefix = '';
        for (const part of context.keys) {
            prefix += (prefix ? ':' : '') + part;
            const row = counts[prefix];
            if (!row) break;
            const n = row.reduce((sum, v) => sum + v, 0);
            const prior = Math.sqrt(n);
            rates = row.map((v, i) => (v + prior * rates[i]) / (n + prior));
        }
        if (context.symmetric) rates[0] = rates[1] = (rates[0] + rates[1]) / 2;
        return colors.map(c => rates[context.index(c)]).concat(rates[3]);
    }

    function scoreContext(action, margin) {
        const band = Math.sign(margin) * Math.floor(Math.log2(1 + Math.abs(margin)));
        return { keys: [action, margin < 0 ? '-' : '+', String(band)], index: color => colors.indexOf(color) };
    }

    function probeHistory(game, actor, target, counts) {
        // A completed v32 probe always identifies this seat to its actor. Only the fact of the check is public.
        if (game.rulesVersion >= 32) return true;
        const previous = game.observedProbes[actor.i].get(target.i) || factions.map(() => [1, 1]);
        return factions.map((role, s) => {
            const base = game.assumedPlayer(actor, role);
            const views = scenarios(game, actor, s, base);
            if (!views.length) views.push({ model: base, weight: 1 });
            const red = views.reduce((sum, { model, weight }) => {
                const rates = handRates(counts, handContext(game, model, target, 'probe', actor.hand.length + 1));
                return sum + weight * rates[0] / (rates[0] + rates[1]);
            }, 0);
            return [previous[s][0] * red, previous[s][1] * (1 - red)];
        });
    }

    // Receives only what is on the public log. The player who made the check
    // uses their own exact clue instead of the social likelihood (see infer).
    function observeProbe(game, actor, target, outcome) {
        if (outcome !== 'none') {
            // Only a visible effect or a direct inspection proves the actor knows the full role.
            game.observedProbes[actor].set(target, true);
            if (outcome === 'inspect') return;
            game.publicClues[target].excluded.add(factions[2]);
        }
        // A draw suggests help, a discard hostility. Neither proves a team.
        // With no reaction, a full or empty hand masks one of the two effects.
        const size = game.players[target].hand.length;
        const missed = size === 0 || size === game.handLimit ? 0.75 : 0.5;
        const signal = (outcome === 'draw' ? 1 : -1) * Math.log(1.5);
        const weights = factions.flatMap(a => factions.map(b => outcome === 'none' ?
            (b === factions[2] ? 0 : Math.log(missed)) : (a === b ? signal : 0)));
        game.addIntelChoiceEvidence({ actor, target }, weights);
    }

    // Older probes could have tested only red, only blue, or both across several plays.
    function probeView(role, test) {
        if (test === 2 || role === test) return { role: factions[role] };
        return { excluded: [factions[test]] };
    }

    function factionProbeClue(history, side, other) {
        if (history === true) return { role: factions[other] }; // This seat played the probe.
        if (side === other) return history.draw ? { role: factions[side] } : null;
        return history.discard ? { excluded: [factions[side]] } : null;
    }

    function scenarios(game, actor, side, base) {
        const played = game.observedProbes[actor.i];
        // A direct reading takes precedence over a deduction from being probed.
        const received = game.soyTeam || side < 2 ? game.receivedProbes?.[actor.i] : null;
        const knowledge = received?.size ? new Map([...received, ...played]) : played;
        const probes = [...knowledge].filter(([seat]) =>
            game.players[seat].alive && !game.publicClues[seat].confirmed && seat !== actor.i);
        if (!probes.length) return [{ model: base, weight: 1 }];
        const expected = game.inferRoles(base);
        if (!expected.weighted.length) return [];
        const views = [];
        if (probes.length === 1) {
            const [seat, history] = probes[0];
            for (const [r, role] of factions.entries()) {
                if (game.rulesVersion >= 32) {
                    const weight = expected.probs[seat][role];
                    const clue = factionProbeClue(history, side, r);
                    if (weight) views.push({ model: clue ? { ...base, probeResults: new Map([[seat, clue]]) } : base,
                        weight, roles: { [seat]: r } });
                    continue;
                }
                const [red, blue] = history[side];
                for (const [test, chance] of [red, blue, Math.max(0, 1 - red - blue)].entries()) {
                    const weight = expected.probs[seat][role] * chance;
                    if (!weight) continue;
                    views.push({ model: { ...base, probeResults: new Map([[seat, probeView(r, test)]]) },
                        weight, roles: { [seat]: r } });
                }
            }
            return views;
        }
        // Sample the joint roster for multiple targets. Only older probes also need a color sample.
        // Fixed quadrature keeps replays deterministic and never consumes the match RNG.
        let pos = 0, upper = expected.weighted[0].weight;
        const strata = 12;
        for (let k = 0; k < strata; k++) {
            const u = (k + 0.5) / strata;
            while (u > upper && pos + 1 < expected.weighted.length) upper += expected.weighted[++pos].weight;
            const roster = expected.weighted[pos].roles, probeResults = new Map(), roles = {};
            for (const [seat, history] of probes) {
                const r = factions.indexOf(roster[seat]);
                roles[seat] = r;
                if (game.rulesVersion >= 32) {
                    const clue = factionProbeClue(history, side, r);
                    if (clue) probeResults.set(seat, clue);
                    continue;
                }
                const v = ((k + 0.5) * 0.61803398875 + (seat + 1) * 0.41421356237) % 1;
                const [red, blue] = history[side];
                probeResults.set(seat, probeView(r, v < red ? 0 : v < red + blue ? 1 : 2));
            }
            views.push({ model: { ...base, probeResults }, weight: 1 / strata, roles });
        }
        return views;
    }

    // Evaluate before exposing the action. Model a private read of a target only
    // if the actor has actually probed them.
    function measure(game, actor, targets, evaluate) {
        const priors = game.roleProbs(null)[actor.i];
        const probed = [...new Set(targets.map(q => q.i))].filter(i => i !== actor.i &&
            game.observedProbes[actor.i].has(i) && game.players[i].alive && !game.publicClues[i].confirmed);
        const rows = [actor.i, ...probed].map(seat => ({ seat, mass: [0, 0, 0], byRole: [[], [], []] }));
        for (const [side, role] of factions.entries()) {
            if (!priors[role]) continue;
            const base = game.assumedPlayer(actor, role);
            for (const { model, weight, roles } of scenarios(game, actor, side, base)) {
                const values = evaluate(model);
                for (const row of rows) {
                    const own = row.seat === actor.i;
                    const r = own ? side : roles?.[row.seat];
                    if (r == null) continue;
                    const w = own ? weight : weight * priors[role];
                    row.mass[r] += w;
                    values.forEach((v, i) => { row.byRole[r][i] = (row.byRole[r][i] || 0) + w * v; });
                }
            }
        }
        for (const row of rows) {
            const n = Math.max(...row.byRole.map(values => values.length));
            const mass = row.mass.reduce((s, w) => s + w, 0);
            const fallback = Array.from({ length: n }, (_, i) => row.byRole.reduce((s, v) => s + (v[i] || 0), 0) / mass);
            row.byRole = row.byRole.map((values, r) => row.mass[r] ? values.map(v => v / row.mass[r]) : fallback.slice());
            delete row.mass;
        }
        return { policy: true, actor: actor.i, rows };
    }

    // The exponent accounts for dependence between repeated decisions.
    // Calibrated against false sub-1% predictions on validation seeds 49000–49159.
    // The private-hand frequency table uses separate self-play seeds 31000–31399.
    const evidenceScale = 0.25;
    function logs(values, smooth) {
        const best = Math.max(...values);
        // A model can give an observed play zero likelihood (private cards,
        // mission incentives, etc.). Limit one play to 10:1 after tempering.
        return values.map(v => best > 0 ? evidenceScale * Math.log(smooth ? Math.max(v / best, 1e-4) : v / best) : 0);
    }

    function apply(game, observation, select) {
        for (const { seat, byRole } of observation.rows) {
            const change = logs(byRole.map(select), game.rulesVersion >= 97);
            if (change.every(v => v === 0)) continue;
            let dest = game.policyLogs[seat];
            if (seat !== observation.actor) {
                const from = game.probedBehavior[observation.actor];
                if (!from.has(seat)) from.set(seat, [0, 0, 0]);
                dest = from.get(seat);
            }
            change.forEach((v, i) => { dest[i] += v; });
            if (game.nonCollectionLogs && seat === observation.actor && !observation.collecting) {
                change.forEach((v, i) => { game.nonCollectionLogs[seat][i] += v; });
            }
            game.policyRevision++;
        }
    }

    function announce(game, observation) {
        const sum = row => row.reduce((a, b) => a + b, 0);
        apply(game, observation, sum);
        for (const row of observation.rows) row.byRole = row.byRole.map(values => {
            const total = sum(values);
            return total ? values.map(v => v / total) : values;
        });
        return observation;
    }

    function behaviorLogs(game, viewer, probs, tr, withoutCollections = false) {
        const history = withoutCollections ? game.nonCollectionLogs : game.policyLogs;
        const evidence = history.map((row, seat) => row.map((v, i) => v + game.publicClues[seat].roleEvidence[factions[i]]));
        game.probedBehavior.forEach((records, actor) => {
            if (actor === viewer?.i) return;
            for (const [seat, row] of records) row.forEach((v, i) => { evidence[seat][i] += v; });
        });
        if (tr) {
            const color = colors.indexOf(game.cards[tr.cardId].color);
            for (const observation of [tr.choiceEvidence, ...(tr.policyReadings || [])]) {
                if (!observation?.policy) continue;
                for (const { seat, byRole } of observation.rows) {
                    if (seat !== observation.actor && observation.actor === viewer.i) continue;
                    if (withoutCollections && observation.collecting && seat === observation.actor) continue;
                    logs(byRole.map(row => row[color]), game.rulesVersion >= 97).forEach((v, i) => { evidence[seat][i] += v; });
                }
            }
        }
        // Report each seat's own behavioral posterior against the legal-deal prior.
        // Using all other seats' guesses here would move an unprobed addressee just
        // because somebody treated them as an ally. Joint tactical questions still
        // integrate over legal three-red / three-blue / two-independent rosters below.
        probs.forEach((prior, seat) => {
            const row = evidence[seat], active = factions.map((r, s) => prior[r] ? row[s] : -Infinity);
            const peak = Math.max(...active);
            if (!Number.isFinite(peak) || factions.filter(r => prior[r] > 0).length <= 1) {
                evidence[seat] = [0, 0, 0];
                return;
            }
            if (row.every(v => v === 0)) return;
            const values = active.map((v, i) => prior[factions[i]] * Math.exp(v - peak));
            const sum = values.reduce((a, b) => a + b);
            factions.forEach((r, i) => { prior[r] = values[i] / sum; });
        });
        if (game.directedIntel?.size) {
            // Use the named recipient of a deliberate, compulsory placement. Freeze the
            // senders' own reads first so these relationships cannot reinforce one another.
            const senders = [...game.directedIntel].map(([seat, targets]) => ({ seat, targets, odds: { ...probs[seat] } }));
            for (const { seat, targets, odds } of senders) {
                if (seat === viewer?.i) continue;
                const side = game.soyTeam && odds[factions[2]] >= 0.75 ? 2 : Number(odds[factions[1]] > odds[factions[0]]);
                const camp = factions[side], trust = odds[camp];
                if (trust < 0.75) continue;
                for (const [target, gifts] of targets) {
                    const count = gifts.own + (side === 2 ? gifts.紅 + gifts.藍 : gifts[colors[side]]);
                    const row = probs[target];
                    if (!count || !row[camp] || row[camp] === 1) continue;
                    // The recipient had no choice. A single compulsory gift from an
                    // unverified sender is weak evidence, even if we suspect their camp.
                    const tentative = game.rulesVersion >= 91 && count === 1 && !gifts.own &&
                        game.players[seat].alive && !game.publicClues[seat].confirmed && !viewer?.probeResults?.get(seat)?.role;
                    // A second gift corroborates the first. Human strategy is less predictable.
                    const factor = 1 + (2 * trust - 1) * (tentative ? 0.3 : count === 1 ? 3 : 8) * (game.players[seat].ai ? 1 : 0.5);
                    const total = 1 + (factor - 1) * row[camp];
                    factions.forEach(r => { row[r] *= (r === camp ? factor : 1) / total; });
                    evidence[target][side] += Math.log(factor);
                }
            }
        }
        return evidence;
    }

    // Masks have already removed every impossible roster. Keep the remaining
    // weights representable even after long runs of correlated observations.
    function relativeWeight(delta, smooth) {
        const weight = Math.exp(delta);
        return smooth ? Math.max(1e-12, weight) : weight;
    }

    function joint(legal, evidence, base, smooth) {
        const weights = legal.map((item, i) => {
            let value = base ? Math.log(base[i]) : 0;
            for (let s = 0; s < item.ranks.length; s++) value += evidence[s][item.ranks[s]];
            return value;
        });
        let peak = -Infinity;
        for (const w of weights) if (w > peak) peak = w;
        if (!Number.isFinite(peak)) return legal.map((item, i) => ({ roles: item.roles, ranks: item.ranks, weight: base ? base[i] : 1 / legal.length }));
        let sum = 0;
        for (let i = 0; i < weights.length; i++) sum += weights[i] = relativeWeight(weights[i] - peak, smooth);
        return legal.map((item, i) => ({ roles: item.roles, ranks: item.ranks, weight: weights[i] / sum }));
    }

    function priorRows(legal, weights) {
        const rows = Array.from({ length: 8 }, () => [0, 0, 0]);
        legal.forEach(({ ranks }, i) => ranks.forEach((r, s) => { rows[s][r] += weights ? weights[i] : 1; }));
        return rows.map(row => Object.fromEntries(factions.map((r, i) => [r, row[i] / (weights ? 1 : legal.length || 1)])));
    }

    function infer(game, viewer, useCache, legacyDisplay = false, showSoyFaction = false) {
        const smooth = game.rulesVersion >= 97 || legacyDisplay;
        const tr = game.transit;
        const inspected = tr && viewer && viewer === game.players[viewer.i] && tr.knownTo.includes(viewer.i);
        const blade = inspected && tr.blade && tr.swappedBy == null && viewer.i !== tr.sender;
        const selfSwap = inspected && tr.swappedBy != null && viewer.i !== tr.swappedBy && tr.choiceEvidence?.target === tr.swappedBy;
        const read = inspected && (tr.choiceEvidence?.policy || tr.policyReadings?.length);
        let key = viewer ? viewer.i + viewer.role : 'public';
        if (legacyDisplay) key += '/display';
        if (showSoyFaction) key += '/soy-display';
        for (const [s, p] of viewer?.probeResults || []) key += '/' + s + (p.role || p.excluded.join(','));
        if (blade || selfSwap || read) key += '/seen' + tr.cardId;
        const epoch = game.sequence + ':' + game.policyRevision + ':' + (game.winner || '');
        if (epoch !== game._inferCacheKey) {
            game._inferCacheKey = epoch;
            game._inferCache.clear();
        }
        if (useCache && game._inferCache.has(key)) return game._inferCache.get(key);
        let code = 0;
        const masks = game.players.map((p, i) => {
            const cl = game.publicClues[i], probed = viewer?.probeResults?.get(i);
            // Only the requesting human's display has access to these two seats.
            const fixed = i === viewer?.i ? viewer.role : !p.alive || game.winner || (showSoyFaction && p.role === factions[2]) ? p.role :
                blade && i === tr.sender ? factions[colors.indexOf(game.cards[tr.cardId].color)] : cl.confirmed || probed?.role;
            let mask = fixed ? 1 << factions.indexOf(fixed) : 7;
            if (!fixed) {
                const factionOnly = game.rulesVersion >= 45 ? p.hero && !game.neutralDraftHeroes.has(p.hero) :
                    p.hero === '刀鋒' || game.heroes[p.hero]?.special;
                if (factionOnly || p.originalHero || (!p.ai && viewer?.role !== factions[2])) mask &= 3;
                for (const r of cl.excluded) mask &= ~(1 << factions.indexOf(r));
                for (const r of probed?.excluded || []) mask &= ~(1 << factions.indexOf(r));
            }
            code = 8 * code + mask;
            return mask;
        });
        const facts = game.policyDeals ||= new Map();
        if (!facts.has(code)) {
            // If the skill user is independent, each restricted public target must be independent too.
            const legal = rosters.filter(({ ranks }) => ranks.every((r, i) => {
                if (!(masks[i] & (1 << r))) return false;
                const targets = game.publicClues[i].skillTargets;
                if (r === 2 && targets) for (const target of targets) if (ranks[target] !== 2) return false;
                return true;
            }));
            facts.set(code, { legal, prior: priorRows(legal) });
        }
        const { legal, prior } = facts.get(code);
        let probs = prior.map(row => ({ ...row })), base;
        if (game.players.some(p => !p.ai) || (game.rulesVersion >= 80 && game.intelChoiceEvidence.size)) {
            // Human actions retain their conservative social likelihood and upper bound.
            const pairs = game.relationshipEvidence(viewer, legal.map(item => item.roles));
            if (pairs.length || game.intelChoiceEvidence.size || selfSwap) {
                base = legal.map(({ roles, ranks }) => {
                    let social = 0;
                    for (const { i, j, logOdds } of pairs) if (game.soyTeam || (ranks[i] !== 2 && ranks[j] !== 2))
                        social += (ranks[i] === ranks[j] ? 0.5 : -0.5) * logOdds;
                    let log = Math.max(-Math.LN2, Math.min(Math.LN2, social));
                    if (selfSwap) log += tr.choiceEvidence.byRole[4 * ranks[tr.swappedBy]][colors.indexOf(game.cards[tr.cardId].color)];
                    for (const { actor, target, weights } of game.intelChoiceEvidence.values())
                        if (actor !== viewer?.i) log += weights[3 * ranks[actor] + ranks[target]];
                    return log;
                });
                const high = Math.max(...base);
                base = base.map(v => relativeWeight(v - high, smooth));
                const sum = base.reduce((a, b) => a + b, 0);
                base = base.map(v => v / sum);
                probs = priorRows(legal, base);
            }
        }
        const initial = game.nonCollectionLogs && probs.map(row => ({ ...row }));
        const evidence = behaviorLogs(game, viewer, probs, read ? tr : null);
        // Old replays retain their original BOT scores. A historical log(0)
        // destroyed the accumulated value, so ignore that entry in the UI.
        if (legacyDisplay) for (const row of evidence)
            for (let i = 0; i < row.length; i++) if (!Number.isFinite(row[i])) row[i] = 0;
        let weighted, support;
        // Every row shown to a player comes from the same possible 3/3/2 deals as the BOT's joint decisions.
        const marginals = deals => {
            const rows = priorRows(deals, deals.map(d => d.weight));
            for (const row of rows) {
                const total = Object.values(row).reduce((sum, value) => sum + value, 0);
                if (total) for (const role of factions) row[role] /= total;
            }
            return rows;
        };
        if (game.rulesVersion >= 54) {
            weighted = joint(legal, evidence, base, smooth);
            probs = marginals(weighted);
        }
        const result = { probs, dealPrior: prior, get weighted() { return weighted ||= joint(legal, evidence, base, smooth); },
            get nonCollectionProbs() {
                if (!initial) return probs;
                if (!support) {
                    support = initial;
                    const evidence = behaviorLogs(game, viewer, support, read ? tr : null, true);
                    if (game.rulesVersion >= 54) support = marginals(joint(legal, evidence, base, smooth));
                }
                return support;
            }
        };
        if (useCache) game._inferCache.set(key, result);
        return result;
    }

    const api = { handContext, handRates, scoreContext, probeHistory, observeProbe, measure, apply, announce, infer, evidenceScale };
    if (typeof module === 'object') module.exports = api;
    else window.FengshengPolicy = api;
})();
