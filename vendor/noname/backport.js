// SPDX-License-Identifier: GPL-3.0-only
// libnoname/noname fb3f2011, character/sp and character/onlyOL.
import {lib, game, ui, get, ai, _status} from "noname";
export const skills = {
	zexing: {
		enable: "phaseUse",
		usable: 1,
		position: "he",
		selectCard: 1,
		filterCard: true,
		discard: false,
		lose: false,
		delay: false,
		filter(event, player) {
			return player.countCards("he") > 0 && game.hasPlayer(target => lib.skill.zexing.filterTarget(null, player, target));
		},
		filterTarget(card, player, target) {
			return target !== player && target.isIn() && !player.getStorage("zexing_refused").includes(target);
		},
		gainable(player, target, suit) {
			return target.getCards("h", card => get.suit(card, target) !== suit && lib.filter.canBeGained(card, player, target));
		},
		attitudeWeight(viewer, target) {
			return viewer === target ? 1 : Math.max(-1, Math.min(1, get.attitude(viewer, target) / 5));
		},
		pickValue(source, target, card) {
			const relation = lib.skill.zexing.attitudeWeight(source, target);
			return get.value(card, source) - relation * get.value(card, target) * 0.6;
		},
		async content(event, trigger, player) {
			let shown = event.cards[0],
				target = event.target;
			while (player.isIn() && target?.isIn()) {
				if (get.owner(shown) !== player || !["h", "e"].includes(get.position(shown))) break;
				const suit = get.suit(shown, player);
				await player.showCards([shown], "择行");
				if (!player.isIn() || !target.isIn()) break;
				const canExchange = lib.skill.zexing.gainable(player, target, suit).length >= 2;
				const choice = await target
					.chooseButton(
						[
							"择行：请选择一项",
							[
								[
									["exchange", "其观看你的手牌并获得两张与展示牌花色不同的牌，然后你获得展示牌"],
									["loseHp", "失去1点体力，其可沿用展示牌重新选择其他角色"],
								],
								"textbutton",
							],
						],
						true
					)
					.set("canExchange", canExchange)
					.set("zexingSource", player)
					.set("zexingShown", shown)
					.set("zexingSuit", suit)
					.set("filterButton", button => button.link !== "exchange" || get.event().canExchange)
					.set("ai", button => {
						const evt = get.event();
						const target = get.player();
						const source = evt.zexingSource;
						const shown = evt.zexingShown;
						const skill = lib.skill.zexing;
						const cards = skill.gainable(source, target, evt.zexingSuit);
						let value;
						if (button.link === "exchange") {
							if (cards.length < 2) return 0;
							const picked = cards
								.slice()
								.sort((a, b) => skill.pickValue(source, target, b) - skill.pickValue(source, target, a))
								.slice(0, 2);
							const loss = picked.reduce((sum, card) => sum + get.value(card, target), 0);
							const sourceGain = picked.reduce((sum, card) => sum + get.value(card, source), 0) - get.value(shown, source);
							let zhiyiValue = 0;
							if (source.hasSkill("tt_zhiyi") && (source.getStat("triggerSkill").tt_zhiyi || 0) < 1) {
								const colors = [...new Set(picked.map(card => get.color(card, false)).filter(color => ["red", "black"].includes(color)))];
								const shownColor = get.color(shown, source);
								const shownInHand = get.position(shown) === "h";
								// 展示牌仍在手中时，其他未知手牌仅按数量估计颜色匹配率。
								const unknown = Math.max(0, source.countCards("h") - (shownInHand ? 1 : 0));
								const first = shownInHand && colors.includes(shownColor) ? 1 : colors.length === 2 ? (unknown > 0 ? 1 : 0) : colors.length === 1 ? 1 - Math.pow(0.5, unknown) : 0;
								const second = ["red", "black"].includes(shownColor) ? (colors.includes(shownColor) ? 1 : 1 - Math.pow(0.5, unknown)) : 0;
								const probability = first + (1 - first) * second;
								let best = null,
									bestEffect = 0;
								for (const current of game.filterPlayer()) {
									const effect = get.effect(current, { name: "draw" }, source, source);
									if (effect > bestEffect) {
										bestEffect = effect;
										best = current;
									}
								}
								zhiyiValue = best ? probability * 4 * skill.attitudeWeight(target, best) : 0;
							}
							value = get.value(shown, target) - loss + 0.6 * skill.attitudeWeight(target, source) * sourceGain + zhiyiValue;
						} else {
							const hpCost = target.hp <= 1 ? 100 : target.hp === 2 ? 16 : target.hp === 3 ? 9 : 6;
							const effect = get.effect(target, { name: "losehp" }, target, target);
							// 仅评估失去体力，不将受伤触发的卖血收益计入。
							value = effect === 0 ? 0 : effect > 0 ? Math.min(8, effect) : -hpCost;
							if (target.hp <= 1) value = Math.min(value, -hpCost);
							if (source.countCards("he") > 0) {
								const options = game
									.filterPlayer()
									.filter(current => current !== target && skill.filterTarget(null, source, current))
									.map(current => {
										// 后续角色仅使用公开体力和手牌数量进行估计。
										const hpRisk = current.hp <= 1 ? 18 : current.hp === 2 ? 10 : 6;
										const harm = current.countCards("h") < 2 ? hpRisk : Math.min(hpRisk, 6);
										return {
											sourceValue: -skill.attitudeWeight(source, current) * harm,
											viewerValue: -skill.attitudeWeight(target, current) * harm,
										};
									})
									.filter(option => option.sourceValue > 0)
									.sort((a, b) => b.sourceValue - a.sourceValue);
								// 后续两名候选目标分别赋予 0.65 和 0.2 权重。
								value += Math.max(-12, Math.min(12, (options[0]?.viewerValue || 0) * 0.65 + (options[1]?.viewerValue || 0) * 0.2));
							}
						}
						return 1 / (1 + Math.exp(-Math.max(-100, Math.min(100, value)) / 8));
					})
					.forResult();
				if (!choice.bool) break;
				// 记录本回合已选择的目标，两个选项均计入。
				player.addTempSkill("zexing_refused", "phaseAfter");
				player.markAuto("zexing_refused", [target]);
				if (choice.links[0] === "exchange") {
					const allowed = lib.skill.zexing.gainable(player, target, suit);
					const result = await player
						.chooseButton(["择行：观看其手牌，选择两张牌获得", target.getCards("h")], 2, true)
						.set("allowed", allowed)
						.set("zexingSource", player)
						.set("zexingTarget", target)
						.set("filterButton", button => get.event().allowed.includes(button.link))
						.set("ai", button => {
							const evt = get.event();
							return 30 + lib.skill.zexing.pickValue(evt.zexingSource, evt.zexingTarget, button.link);
						})
						.forResult();
					if (result.bool) {
						// 等待获得牌及知意结算完毕，再交出展示牌。
						await player.gain(result.links, target, "giveAuto");
						if (player.isIn() && target.isIn() && get.owner(shown) === player && ["h", "e"].includes(get.position(shown))) {
							await player.give(shown, target);
						}
					}
					break;
				}
				await target.loseHp();
				if (!player.isIn() || !lib.skill.zexing.filter(event, player)) break;
				if (get.owner(shown) !== player || !["h", "e"].includes(get.position(shown))) break;
				// 选项二沿用最初展示的牌，仅重新选择目标。
				const next = await player
					.chooseTarget("择行：沿用展示牌，可重新选择一名其他角色", lib.skill.zexing.filterTarget)
					.set("ai", target => -get.attitude(get.player(), target))
					.forResult();
				if (!next.bool) break;
				target = next.targets[0];
			}
		},
		check: card => 6 - get.value(card),
		ai: { order: 7, result: { target: -1 } },
		subSkill: {
			refused: { charlotte: true, onremove: true },
		},
	},
	tt_zhiyi: {
		trigger: { global: ["gainAfter", "loseAsyncAfter"] },
		usable: 1,
		filter(event, player) {
			// 多人获得事件由 loseAsync 汇总，避免其子 gain 事件重复触发。
			if (event.name === "gain" && event.getParent().name === "loseAsync") return false;
			const own = event.getg(player) || [];
			const lost = event.getl(player)?.cards2 || [];
			const cards = own.slice();
			for (const target of game.filterPlayer()) {
				if (target === player) continue;
				for (const card of event.getg(target) || []) {
					if (lost.includes(card) && !cards.includes(card)) cards.push(card);
				}
			}
			const colors = cards.map(card => get.color(card, false)).filter(color => color === "red" || color === "black");
			return colors.length > 0 && player.hasCard(card => !cards.includes(card) && colors.includes(get.color(card, player)), "h");
		},
		async cost(event, trigger, player) {
			event.result = await player
				.chooseTarget(get.prompt("tt_zhiyi"), "令一名角色摸一张牌", (card, player, target) => target.isIn())
				.set("ai", target => get.effect(target, { name: "draw" }, get.player(), get.player()))
				.forResult();
		},
		async content(event, trigger, player) {
			if (event.targets[0].isIn()) await event.targets[0].draw();
		},
	},
	olsbguqu: {
		audio: 2,
		forced: true,
		group: ["olsbguqu_show", "olsbguqu_draw"],
		global: "olsbguqu_nouse",
		subSkill: {
			show: {
				direct: true,
				charlotte: true,
				trigger: {
					global: ["showCardsEnd", "phaseAfter"],
				},
				filter(event, player) {
					if (event.name === "showCards") {
						return _status.currentPhase === player && get.itemtype(event.cards) === "cards";
					}
					return true;
				},
				async content(event, trigger, player) {
					if (trigger.name === "showCards") {
						game.broadcastAll(function (cards) {
							cards.forEach(card => card.addGaintag("olsbguqu_tag"));
						}, trigger.cards);
					} else {
						// 每回合结束删除标记
						game.players.forEach(current => current.removeGaintag("olsbguqu_tag"));
					}
				},
			},
			nouse: {
				mod: {
					cardEnabled(card, player) {
						const source = _status.currentPhase;
						if (!source?.hasSkill("olsbguqu") || source === player || !player.countCards("h", card2 => card2.hasGaintag("olsbguqu_tag"))) {
							return;
						}
						let cards = [];
						if (get.itemtype(card) === "card") {
							cards = [card];
						} else {
							cards = card.cards || [];
						}
						if (!cards.length) {
							return false;
						}
						if (cards.some(card => !card.hasGaintag("olsbguqu_tag"))) {
							return false;
						}
					},
					cardSavable(card, player) {
						const source = _status.currentPhase;
						if (!source.hasSkill("olsbguqu") || source === player || !player.countCards("h", card2 => card2.hasGaintag("olsbguqu_tag"))) {
							return;
						}
						let cards = [];
						if (get.itemtype(card) === "card") {
							cards = [card];
						} else {
							cards = card.cards || [];
						}
						if (!cards.length) {
							return false;
						}
						if (cards.some(card => !card.hasGaintag("olsbguqu_tag"))) {
							return false;
						}
					},
				},
			},
			draw: {
				forced: true,
				trigger: {
					global: "useCardAfter",
				},
				filter(event, player) {
					return event.player.hasHistory("lose", evt => {
						const evtx = evt.relatedEvent || evt.getParent();
						if (event != evtx) {
							return false;
						}
						if (typeof evt.gaintag_map === "object" && Object.values(evt.gaintag_map).some?.(tags => tags.includes("olsbguqu_tag"))) {
							return true;
						}
					});
				},
				async content(event, trigger, player) {
					await player.draw(2);
				},
				mod: {
					aiOrder(player, card, num) {
						if (get.itemtype(card) === "card" && card.hasGaintag("olsbguqu_tag")) return 30;
					},
				},
			},
		},
	},
	olsbzuifeng: {
		audio: 2,
		enable: "phaseUse",
		selectCard: 1,
		selectTarget: 1,
		position: "h",
		locked: false,
		usable(skill, player) {
			return player.maxHp;
		},
		filterCard(card, player) {
			if (player.countCards("h", card2 => get.suit(card) === get.suit(card2)) !== 1) {
				return false;
			}
			return lib.filter.cardDiscardable(card, player, "olsbzuifeng");
		},
		filterTarget: () => true,
		filter(event, player) {
			return player.hasCard(card => player.countCards("h", card2 => get.suit(card) === get.suit(card2)) === 1 && lib.filter.cardDiscardable(card, player, "olsbzuifeng"), "h");
		},
		async content(event, trigger, player) {
			player.addTempSkill("olsbzuifeng_times", "phaseChange");
			player.addMark("olsbzuifeng_times", 1);
			const suit = get.suit(event.cards[0]);
			const target = event.targets[0];
			if (!target.countCards("h")) return;
			const att = get.attitude(player, target);
			const result = await player
				.choosePlayerCard({
					prompt: `醉锋：展示${get.translation(target)}的一张手牌`,
					target,
					position: "h",
					forced: true,
					visible: true,
					selectButton: 1,
					chooseonly: true,
					att,
					suit,
					ai(button) {
						const player = get.player();
						if (!player.hasSkill("olsbguqu")) return 0;
						const target = get.event().target;
						const card = button.link;
						if (target === player) {
							const val = player.getUseValue(card);
							if (val > 0 && player.hasUseTarget(card, true, true)) return val;
							return !lib.skill.olsbzuifeng.filterCard(card, player);
						}
						// 采用att调控收益正负，是同花色提高绝对值，是闪提高绝对值但更重要
						return get.value(card) * -get.event().att * (1 + 5 * (get.event().suit === get.suit(card)) + 10 * (card.name === "shan"));
					},
				})
				.forResult();
			if (result?.links?.length) {
				const card = result.links[0];
				await player.showCards(card);
				const discardedCard = event.cards[0];
				if (get.suit(card) === get.suit(discardedCard)) {
					await target.damage("fire");
				}
				if (!((player === target && player.canUse(get.autoViewAs({ name: "jiu" }, [card]), player, false, true)) || (player !== target && lib.filter.targetEnabled2(get.autoViewAs({ name: "jiu" }, [card]), target, player)))) {
					return;
				}
				const jiuResult = await target
					.chooseBool({
						prompt: `醉锋：是否将${get.translation(card)}当【酒】对${get.translation(player)}使用？`,
						source: player,
						card,
						ai() {
							const player = get.player();
							const card = get.event().card;
							if (player === get.event().source) {
								return !player.hasUseTarget(card, true, true);
							} else {
								const source = get.event().source;
								return get.attitude(player, source) > 0;
							}
						},
					})
					.forResult();
				if (jiuResult?.bool) {
					await target.useCard({
						card: { name: "jiu" },
						cards: [card],
						targets: [player],
						addCount: true,
					});
				}
				if (target === player) {
					return;
				}
				player.storage.olsbzuifeng = [
					target.name,
					target
						.getCards("h")
						.map(card => get.suit(card))
						.unique(),
				];
				player.when({ player: "phaseChange" }).then(() => delete player.storage.olsbzuifeng);
			}
		},
		ai: {
			order: 20,
			result: {
				player(player, target) {
					// 未看过/喂酒/最后一次看对面，其余看自己，牌少看队友/自己，小概率看对面
					const handcards = player.getCards("h");
					if (handcards.length === 1) return -666;
					const used = player.getHistory("useSkill", evt => {
						return evt.skill === "olsbzuifeng" && evt.event.getParent("phaseUse") == get.event().getParent("phaseUse");
					}).length;
					const left = player.maxHp - used - 1;
					const att = get.attitude(player, target);
					const info = player.storage.olsbzuifeng;
					if (left) {
						const enableCardsNum = handcards.filter(card => lib.skill.olsbzuifeng.filterCard(card, player)).length;
						if (handcards.length < 3) {
							const rand = enableCardsNum === 1 && !info ? Math.random() * get.damageEffect(target, player, player, "fire") : 0;
							if (att <= 0) {
								return -6 + rand;
							} else {
								if (handcards.length < 2 && player === target) return -666;
								return 1 + (player !== target) * (Math.random() - 0.2);
							}
						} else {
							if (info && !target.countCards("h", card => card.hasGaintag("olsbguqu_tag"))) {
								if (target !== player) return -666;
								return 10;
							}
							return 11 + get.damageEffect(target, player, player);
						}
					} else {
						if (!info) {
							return get.damageEffect(target, player, player);
						}
						if (att <= 0) {
							if (target.name === info[0] && info[1].includes(get.suit(ui.selected.cards[0]))) {
								return get.damageEffect(target, player, player, "fire");
							} else {
								return -666;
							}
						} else {
							return 1;
						}
					}
				},
			},
		},
		subSkill: {
			times: {
				charlotte: true,
				direct: true,
				mark: true,
				onremove: true,
				intro: {
					marktext: "醉",
					content(storage, player) {
						return `已发动次数：${player.countMark("olsbzuifeng_times")}/${player.maxHp}`;
					},
				},
			},
		},
	},
};
export const translate = {
  "zexing": "择行",
  "zexing_info": "出牌阶段限一次，你可展示一张牌并选择一名其他角色，令其选择一项：1.你观看其手牌并获得两张与展示牌花色不同的牌，然后其获得展示牌；2.其失去1点体力，然后你可重新选择一名其他角色并重复此流程（本回合每名角色限一次）。",
  "tt_zhiyi": "知意",
  "tt_zhiyi_info": "每回合限一次，当你获得牌后或其他角色获得你的牌后，若你手牌中有其他此颜色的牌，你可令一名角色摸一张牌。",
  "olsbguqu": "顾曲",
  "olsbguqu_info": "锁定技，你的回合内：被展示过的手牌本回合称为“阙”；有“阙”的其他角色只能使用“阙”；“阙”被使用后，你摸两张牌。",
  "olsbguqu_tag": "阙",
  "olsbzuifeng": "醉锋",
  "olsbzuifeng_info": "出牌阶段限体力上限次，你可弃置一个花色的唯一手牌并选择一名角色，你观看其的手牌并展示其中一张。若弃置牌与展示牌花色相同，你对其造成1点火焰伤害。其可将此牌当【酒】对你使用。"
};
