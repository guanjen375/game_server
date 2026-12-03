// Draft shared by the browser and the authoritative room worker.
(() => {
    'use strict';
    const source =
        typeof module === 'object' ? require('./sanguosha-ol-roster.js') : window.SanguoshaOlRoster;
    const heroes = Object.entries(source)
        .flatMap(([pack, rows]) =>
            rows.map(([id, name, faction, max, start, skills]) => ({
                id,
                name,
                faction,
                max,
                hp: start || max,
                pack,
                skills: skills.split(' ')
            }))
        )
        .sort((a, b) => a.id - b.id);
    const byId = new Map(heroes.map((h, index) => [h.id, { ...h, index }]));
    const factions = ['魏', '蜀', '吳', '群', '晉'];
    class Draft {
        constructor(seats) {
            this.seats = seats.map((s, i) => ({ bot: s === 'bot', seat: i, id: null, role: null }));
        }
        actor() {
            return this.seats.findIndex((p) => !p.bot && !p.id);
        }
        available() {
            const roles = ['主公', '忠臣', '反賊', '反賊'];
            for (const p of this.seats) if (p.role) roles.splice(roles.indexOf(p.role), 1);
            return {
                roles,
                heroes: heroes.filter((h) => !this.seats.some((p) => p.id === h.id)).map((h) => h.id)
            };
        }
        choose(seat, move) {
            const options = this.available();
            if (
                seat !== this.actor() ||
                !options.heroes.includes(move?.id) ||
                !options.roles.includes(move.role)
            )
                return false;
            const h = byId.get(move.id);
            const faction = h.faction === '神' ? (move.faction ?? factions[0]) : h.faction;
            if (h.faction === '神' && !factions.includes(faction)) return false;
            Object.assign(this.seats[seat], { id: move.id, role: move.role, faction });
            if (this.actor() < 0) {
                const left = this.available();
                const draw = (list) => list.splice(Math.floor(Math.random() * list.length), 1)[0];
                for (const p of this.seats)
                    if (p.bot) {
                        p.id = draw(left.heroes);
                        p.role = draw(left.roles);
                        const fixed = byId.get(p.id).faction;
                        p.faction =
                            fixed === '神' ? factions[Math.floor(Math.random() * factions.length)] : fixed;
                    }
            }
            return true;
        }
        view(seat) {
            const mine = this.actor() === seat;
            return {
                draft: true,
                over: false,
                actor: this.actor(),
                players: this.seats.map((p) =>
                    p.seat === seat ? { ...p } : { bot: p.bot, seat: p.seat, role: p.role, id: null }
                ),
                roles: mine ? this.available().roles : [],
                heroes: mine ? this.available().heroes : []
            };
        }
    }
    const api = { Draft, heroes, byId, factions };
    if (typeof module === 'object') module.exports = api;
    else window.OlDraft = api;
})();
