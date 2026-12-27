import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Crown,
  GitBranch,
  HardDrive,
  Lock,
  RotateCcw,
  Swords,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { HexWarBoard } from './HexWarBoard';
import { StoriesProceduralAudio } from './proceduralAudio';
import { StoryTreeView } from './StoryTreeView';
import {
  CHARACTER_ORDER,
  STAT_KEYS,
  STAT_LABELS,
  STORIES_CATALOG,
  STORY_PROFILES,
  activeEndingForRun,
  chooseCampaignOption,
  clearStorySlot,
  currentCampaignEvent,
  endingRequirementLabel,
  endingRequirementMet,
  findEndingById,
  formatHistoricalDate,
  formatHistoricalYear,
  isCampaignComplete,
  listStorySlots,
  loadStorySlot,
  saveStorySlot,
  startCampaignRun,
  type BattleRecord,
  type CampaignRun,
  type CharacterId,
} from './tsbeStoriesEngine';

export interface StoriesOfEmpiresAppProps {
  isTouchLayout: boolean;
  onExitToStudio: () => void;
}

type GameView = 'title' | 'chronicle' | 'tree' | 'war' | 'codex' | 'saves';

export const StoriesOfEmpiresApp: React.FC<StoriesOfEmpiresAppProps> = ({
  isTouchLayout,
  onExitToStudio,
}) => {
  const audioRef = useRef<StoriesProceduralAudio | null>(null);
  if (!audioRef.current) {
    audioRef.current = new StoriesProceduralAudio();
  }

  const [view, setView] = useState<GameView>('title');
  const [character, setCharacter] = useState<CharacterId>('alexander');
  const [runs, setRuns] = useState<Record<CharacterId, CampaignRun>>(() => ({
    alexander: startCampaignRun('alexander'),
    napoleon: startCampaignRun('napoleon'),
    muhammad_ali: startCampaignRun('muhammad_ali'),
  }));
  const [discoveredEndings, setDiscoveredEndings] = useState<string[]>([]);
  const [muted, setMuted] = useState(false);
  const [slotNotice, setSlotNotice] = useState<string | null>(null);
  const [slotRefresh, setSlotRefresh] = useState(0);
  const [activeBattle, setActiveBattle] = useState<{ eventId: string; battleName: string } | null>(
    null,
  );

  // Clean up procedural music scheduler on unmount
  useEffect(() => {
    const audio = audioRef.current!;
    return () => audio.dispose();
  }, []);

  // Route procedural music bed dynamically based on active screen
  useEffect(() => {
    const audio = audioRef.current!;
    if (view === 'title') audio.setBed('menu');
    else if (view === 'war') audio.setBed('battle');
    else audio.setBed('story');
  }, [view]);

  const story = STORIES_CATALOG[character];
  const profile = STORY_PROFILES[character];
  const run = runs[character];
  const currentEv = currentCampaignEvent(story, run);
  const complete = isCampaignComplete(story, run);
  const activeEnding = activeEndingForRun(story, run);
  const discoveredSet = useMemo(() => new Set(discoveredEndings), [discoveredEndings]);
  const slots = useMemo(() => {
    void slotRefresh;
    return listStorySlots();
  }, [slotRefresh]);

  const persistAutosave = (
    nextRuns: Record<CharacterId, CampaignRun>,
    nextDiscovered: string[],
    activeChar: CharacterId,
  ) => {
    saveStorySlot(0, {
      runs: nextRuns,
      discoveredEndings: nextDiscovered,
      activeCharacter: activeChar,
    });
    setSlotRefresh((v) => v + 1);
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    audioRef.current!.setMuted(next);
  };

  const handleStartFigure = (ch: CharacterId, reset = false) => {
    audioRef.current!.playSfx('select');
    setCharacter(ch);
    if (reset) {
      const fresh = { ...runs, [ch]: startCampaignRun(ch) };
      setRuns(fresh);
      persistAutosave(fresh, discoveredEndings, ch);
    }
    setView('chronicle');
  };

  const handleChoose = (optionId: 'canon' | 'diverge') => {
    const nextRun = chooseCampaignOption(story, run, optionId);
    if (nextRun === run) {
      audioRef.current!.playSfx('deny');
      return;
    }
    const nextRuns = { ...runs, [character]: nextRun };
    const endRec = activeEndingForRun(story, nextRun);
    let nextDiscovered = discoveredEndings;
    if (endRec && !discoveredEndings.includes(endRec.id)) {
      nextDiscovered = [...discoveredEndings, endRec.id];
      setDiscoveredEndings(nextDiscovered);
      audioRef.current!.playSfx('victory');
    } else {
      audioRef.current!.playSfx(optionId === 'canon' ? 'coin' : 'select');
    }
    setRuns(nextRuns);
    persistAutosave(nextRuns, nextDiscovered, character);
  };

  const handleLaunchBattle = (eventId: string, battleName: string) => {
    audioRef.current!.playSfx('march');
    setActiveBattle({ eventId, battleName });
    setView('war');
  };

  const handleBattleResolved = (record: BattleRecord) => {
    const updatedRun: CampaignRun = {
      ...run,
      battles: { ...run.battles, [record.eventId]: record },
      resources: {
        ...run.resources,
        influence: run.resources.influence + (record.winner === 'player' ? 4 : -1),
        manpower: Math.max(0, run.resources.manpower + (record.winner === 'player' ? 2 : -3)),
      },
    };
    const nextRuns = { ...runs, [character]: updatedRun };
    setRuns(nextRuns);
    persistAutosave(nextRuns, discoveredEndings, character);
  };

  const handleSaveToSlot = (slot: number) => {
    audioRef.current!.playSfx('coin');
    saveStorySlot(slot, {
      runs,
      discoveredEndings,
      activeCharacter: character,
    });
    setSlotRefresh((v) => v + 1);
    setSlotNotice(`Saved campaign to Slot ${slot} (FNV-1a checksum verified).`);
  };

  const handleLoadFromSlot = (slot: number) => {
    const snap = loadStorySlot(slot);
    if (!snap) {
      audioRef.current!.playSfx('deny');
      setSlotNotice(`Slot ${slot === 0 ? 'Autosave' : slot} is empty or checksum invalid.`);
      return;
    }
    audioRef.current!.playSfx('select');
    setRuns((prev) => ({
      alexander: snap.runs.alexander ?? prev.alexander,
      napoleon: snap.runs.napoleon ?? prev.napoleon,
      muhammad_ali: snap.runs.muhammad_ali ?? prev.muhammad_ali,
    }));
    setDiscoveredEndings(snap.discoveredEndings ?? []);
    setCharacter(snap.activeCharacter);
    setSlotNotice(`Loaded ${STORY_PROFILES[snap.activeCharacter].displayName} from Slot ${slot === 0 ? 'Autosave' : slot}.`);
    setView('chronicle');
  };

  const handleClearSlot = (slot: number) => {
    audioRef.current!.playSfx('tap');
    clearStorySlot(slot);
    setSlotRefresh((v) => v + 1);
    setSlotNotice(`Cleared Slot ${slot === 0 ? 'Autosave' : slot}.`);
  };

  const totalEventsCount =
    STORIES_CATALOG.alexander.events.length +
    STORIES_CATALOG.napoleon.events.length +
    STORIES_CATALOG.muhammad_ali.events.length;
  const totalEndingsCount =
    STORIES_CATALOG.alexander.endings.length +
    STORIES_CATALOG.napoleon.endings.length +
    STORIES_CATALOG.muhammad_ali.endings.length +
    3;

  const isFateNode = currentEv ? (story.fateNodes ?? []).includes(currentEv.id) : false;
  const btnTouch = isTouchLayout ? 'min-h-[44px]' : 'min-h-[36px]';

  return (
    <div
      data-tsbe-surface="stories-of-empires"
      className="h-full w-full flex flex-col bg-[#0A0907] text-[#F2ECE0] overflow-hidden selection:bg-[#D6B26E] selection:text-[#0A0907]"
    >
      {/* Top 3-Zone Header Bar (Brand · Nav Links · Primary Action) */}
      <header className="h-14 px-4 sm:px-6 border-b border-[#2D281E] bg-[#14120E] flex items-center justify-between gap-4 shrink-0">
        <button
          type="button"
          onClick={() => {
            audioRef.current!.playSfx('tap');
            setView('title');
          }}
          className="font-display text-base sm:text-lg font-semibold tracking-wider text-[#D6B26E] whitespace-nowrap shrink-0 cursor-pointer"
        >
          Stories of Empires
        </button>

        <nav className="hidden md:flex items-center gap-6 text-sm">
          {(
            [
              { id: 'chronicle', label: 'Chronicle' },
              { id: 'tree', label: 'Story Tree' },
              { id: 'war', label: 'Hex War' },
              { id: 'codex', label: 'Endings' },
              { id: 'saves', label: 'Save Slots' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                audioRef.current!.playSfx('tap');
                if (item.id === 'war' && !activeBattle) {
                  const firstWar =
                    story.events.find((e) => e.war) ?? story.events[0];
                  setActiveBattle({
                    eventId: firstWar.id,
                    battleName: firstWar.war ?? firstWar.title,
                  });
                }
                setView(item.id);
              }}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                view === item.id
                  ? 'text-[#D6B26E] underline underline-offset-8'
                  : 'text-[#A89E8A] hover:text-[#F2ECE0]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={muted ? 'Unmute Audio' : 'Mute Audio'}
            className="min-h-[40px] min-w-[40px] rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-[#D6B26E] flex items-center justify-center cursor-pointer"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => {
              audioRef.current!.dispose();
              onExitToStudio();
            }}
            className="min-h-[40px] px-3 rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-xs text-[#F2ECE0] flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-[#D6B26E]" />
            <span>TSBE Studio</span>
          </button>
        </div>
      </header>

      {/* VIEW 1: TITLE & HISTORICAL FIGURE SELECT */}
      {view === 'title' && (
        <main className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-8">
          <div className="max-w-5xl mx-auto space-y-8">
            <section className="space-y-3 border-b border-[#2D281E] pb-6">
              <div className="text-xs font-mono text-[#A89E8A] tabular-nums">
                Powered by TSBE · {totalEventsCount} Historical Events · {totalEndingsCount} Authored Endings · Seeded 9×9 Hex War
              </div>
              <h1 className="font-display text-3xl sm:text-5xl text-[#F2ECE0] tracking-wide text-balance">
                A life, a realm, a choice.
              </h1>
              <p className="text-base text-[#A89E8A] max-w-2xl leading-relaxed">
                Step into three sourced historical lives. Hold to the recorded chronicle or diverge at critical Fate Nodes when your character stats meet the threshold.
              </p>
              {slots[0]?.filled && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => handleLoadFromSlot(0)}
                    className="min-h-[44px] px-5 rounded-[4px] bg-[#D6B26E] text-[#0A0907] text-sm font-semibold hover:opacity-90 cursor-pointer"
                  >
                    Continue Autosave ({STORY_PROFILES[slots[0].activeCharacter!].displayName} · Ch.{' '}
                    {slots[0].chapter}/{slots[0].totalEvents})
                  </button>
                </div>
              )}
            </section>

            <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {CHARACTER_ORDER.map((ch) => {
                const p = STORY_PROFILES[ch];
                const st = STORIES_CATALOG[ch];
                const r = runs[ch];
                const hasProgress = r.choices.length > 0;
                return (
                  <article
                    key={ch}
                    className="bg-[#14120E] border border-[#2D281E] rounded-[4px] p-5 flex flex-col justify-between gap-5"
                  >
                    <div className="space-y-2.5">
                      <div className="text-xs font-mono text-[#D6B26E] tabular-nums">
                        {p.eraLabel} · {st.events.length} events · {st.endings.length + 1} endings
                      </div>
                      <h2 className="font-display text-xl text-[#F2ECE0]">{p.displayName}</h2>
                      <p className="text-sm text-[#A89E8A] leading-relaxed">{p.epithet}</p>

                      <div className="pt-2 border-t border-[#2D281E] grid grid-cols-5 gap-1 text-center font-mono text-[11px] tabular-nums">
                        {STAT_KEYS.map((k) => (
                          <div key={k} className="bg-[#0A0907] rounded-[4px] py-1.5">
                            <div className="text-[#A89E8A] text-[10px]">{STAT_LABELS[k].slice(0, 3)}</div>
                            <div className="text-[#F2ECE0]">{p.stats[k]}</div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleStartFigure(ch, false)}
                        className="flex-1 min-h-[44px] px-4 rounded-[4px] bg-[#D6B26E] text-[#0A0907] text-xs font-semibold hover:opacity-90 cursor-pointer"
                      >
                        {hasProgress ? `Resume (Ch. ${Math.min(r.index + 1, st.events.length)})` : 'Begin Chronicle'}
                      </button>
                      {hasProgress && (
                        <button
                          type="button"
                          onClick={() => handleStartFigure(ch, true)}
                          title="Restart Campaign"
                          className="min-h-[44px] min-w-[44px] rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-[#A89E8A] hover:text-[#F2ECE0] flex items-center justify-center cursor-pointer"
                        >
                          <RotateCcw className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </section>
          </div>
        </main>
      )}

      {/* VIEW 2: CHRONICLE PLAY VIEW (ALL 94 EVENTS + STATS-GATED ENDINGS) */}
      {view === 'chronicle' && (
        <main className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6">
          <div className="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-[1fr_290px] gap-6 items-start">
            {/* Active Event or Resolved Ending */}
            <section className="bg-[#14120E] border border-[#2D281E] rounded-[4px] p-5 sm:p-7 space-y-5">
              {!complete && currentEv ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[#D6B26E] tabular-nums">
                    <span>
                      {profile.displayName} · Chapter {run.index + 1} of {story.events.length}
                      {isFateNode ? ' · FATE NODE' : ''}
                    </span>
                    <span className="text-[#A89E8A]">
                      {formatHistoricalDate(currentEv.year, currentEv.season)} · {currentEv.place.name}
                    </span>
                  </div>

                  <h1 className="font-display text-2xl sm:text-3xl text-[#F2ECE0] leading-snug text-balance">
                    {currentEv.title}
                  </h1>

                  <p className="text-base text-[#F2ECE0]/90 leading-relaxed">{currentEv.summary}</p>

                  {currentEv.why && (
                    <p className="text-sm italic text-[#A89E8A] leading-relaxed border-t border-[#2D281E] pt-3">
                      {currentEv.why}
                    </p>
                  )}

                  {/* Seeded 9x9 Hex War Trigger for War Events */}
                  {currentEv.war && (
                    <div className="p-4 bg-[#1D1A14] border border-[#D6B26E]/60 rounded-[4px] flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-display text-sm text-[#D6B26E] flex items-center gap-2">
                          <Swords className="w-4 h-4" />
                          <span>{currentEv.war}</span>
                        </div>
                        <div className="text-xs text-[#A89E8A] font-mono mt-0.5">
                          {run.battles[currentEv.id]
                            ? `Resolved: ${run.battles[currentEv.id].winner === 'player' ? 'Victory' : 'Defeat'} (${run.battles[currentEv.id].ticks} ticks · ${run.battles[currentEv.id].hashHex})`
                            : 'Deterministic 9×9 Hex War tactical encounter ready'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleLaunchBattle(currentEv.id, currentEv.war!)}
                        className={`${btnTouch} px-4 rounded-[4px] bg-[#D6B26E] text-[#0A0907] text-xs font-semibold hover:opacity-90 cursor-pointer`}
                      >
                        {run.battles[currentEv.id] ? 'Replay Hex War' : 'Command 9×9 Hex War'}
                      </button>
                    </div>
                  )}

                  {/* Canon vs. Diverge Decision Cards */}
                  <div className="space-y-3 pt-2">
                    <div className="text-xs font-mono text-[#A89E8A]">
                      {currentEv.choice ?? 'Decide the course of the chronicle'}
                    </div>
                    {currentEv.options.map((opt) => {
                      const optId = opt.id === 'diverge' ? 'diverge' : 'canon';
                      const targetEnding = opt.ending ? findEndingById(story, opt.ending) : null;
                      const gatedLocked = targetEnding ? !endingRequirementMet(targetEnding, run) : false;
                      const reqLabel = targetEnding ? endingRequirementLabel(targetEnding) : null;

                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={gatedLocked}
                          onClick={() => handleChoose(optId)}
                          className={`w-full text-left p-4 rounded-[4px] border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                            optId === 'canon'
                              ? 'bg-[#1D1A14] border-[#2D281E] hover:border-[#D6B26E]'
                              : 'bg-[#17130D] border-[#D6B26E]/50 hover:border-[#D6B26E]'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-[#F2ECE0]">{opt.label}</span>
                            <span className="font-mono text-[11px] text-[#D6B26E] flex items-center gap-1">
                              {gatedLocked && <Lock className="w-3 h-3" />}
                              {optId === 'canon'
                                ? 'Historical Record'
                                : targetEnding
                                  ? reqLabel
                                    ? `Diverge Ending (${reqLabel})`
                                    : 'Diverge Ending'
                                  : 'Diverge Path'}
                            </span>
                          </div>
                          {opt.outcome && (
                            <div className="mt-1 text-xs text-[#A89E8A]">{opt.outcome}</div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                /* Campaign Ending Screen */
                <div className="space-y-5 py-2">
                  <div className="flex items-center gap-2 text-xs font-mono text-[#D6B26E]">
                    <Crown className="w-4 h-4" />
                    <span>
                      {activeEnding?.type === 'canon' ? 'Historical Close Reached' : 'Alternate History Ending'}
                    </span>
                  </div>
                  <h1 className="font-display text-3xl text-[#F2ECE0]">
                    {activeEnding?.title ?? 'Chronicle Complete'}
                  </h1>
                  <p className="text-base text-[#F2ECE0]/90 leading-relaxed">
                    {activeEnding?.text}
                  </p>
                  <div className="pt-3 border-t border-[#2D281E] flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={() => handleStartFigure(character, true)}
                      className="min-h-[44px] px-5 rounded-[4px] bg-[#D6B26E] text-[#0A0907] text-xs font-semibold hover:opacity-90 cursor-pointer"
                    >
                      Play Again
                    </button>
                    <button
                      type="button"
                      onClick={() => setView('tree')}
                      className="min-h-[44px] px-4 rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-xs text-[#F2ECE0] cursor-pointer"
                    >
                      Inspect Story Tree
                    </button>
                    <button
                      type="button"
                      onClick={() => setView('title')}
                      className="min-h-[44px] px-4 rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-xs text-[#A89E8A] hover:text-[#F2ECE0] cursor-pointer"
                    >
                      Choose Another Figure
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Right Ledger: Character Stats + Realm Resources + Recent Record */}
            <aside className="bg-[#14120E] border border-[#2D281E] rounded-[4px] p-4 space-y-5">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs font-mono text-[#A89E8A]">
                  <span>Character Stats</span>
                  <span className="text-[#D6B26E]">{profile.codename}</span>
                </div>
                {STAT_KEYS.map((key) => (
                  <div key={key} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#A89E8A]">{STAT_LABELS[key]}</span>
                      <span className="font-mono tabular-nums text-[#F2ECE0]">{run.stats[key]}</span>
                    </div>
                    <div className="h-1.5 bg-[#0A0907] rounded-[2px] overflow-hidden">
                      <div
                        className="h-full bg-[#D6B26E]"
                        style={{ width: `${run.stats[key]}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="border-t border-[#2D281E] pt-4 space-y-2">
                <div className="text-xs font-mono text-[#A89E8A]">Realm Treasury</div>
                <div className="grid grid-cols-2 gap-2 font-mono text-xs tabular-nums">
                  <div className="p-2 bg-[#0A0907] rounded-[4px]">
                    <div className="text-[#A89E8A] text-[10px]">Influence</div>
                    <div className="text-[#F2ECE0]">{run.resources.influence}</div>
                  </div>
                  <div className="p-2 bg-[#0A0907] rounded-[4px]">
                    <div className="text-[#A89E8A] text-[10px]">Coin</div>
                    <div className="text-[#F2ECE0]">{run.resources.coin}</div>
                  </div>
                  <div className="p-2 bg-[#0A0907] rounded-[4px]">
                    <div className="text-[#A89E8A] text-[10px]">Manpower</div>
                    <div className="text-[#F2ECE0]">{run.resources.manpower}</div>
                  </div>
                  <div className="p-2 bg-[#0A0907] rounded-[4px]">
                    <div className="text-[#A89E8A] text-[10px]">Food</div>
                    <div className="text-[#F2ECE0]">{run.resources.food}</div>
                  </div>
                </div>
              </div>

              <div className="border-t border-[#2D281E] pt-4 space-y-2">
                <div className="text-xs font-mono text-[#A89E8A]">
                  Recorded Decisions ({run.choices.length})
                </div>
                {run.choices.length === 0 ? (
                  <p className="text-xs text-[#A89E8A]">No choices recorded yet.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {run.choices.slice(-5).reverse().map((c, idx) => (
                      <div key={`${c.eventId}-${idx}`} className="text-xs text-[#A89E8A]">
                        <span className="font-mono text-[#D6B26E]">{c.optionId}</span> · {c.label}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </aside>
          </div>
        </main>
      )}

      {/* VIEW 3: DBH STORY TREE */}
      {view === 'tree' && (
        <StoryTreeView
          story={story}
          run={run}
          discoveredEndings={discoveredSet}
          onSelectTapSfx={() => audioRef.current!.playSfx('tap')}
        />
      )}

      {/* VIEW 4: 9×9 SEEDED HEX WAR */}
      {view === 'war' && (
        <HexWarBoard
          eventId={activeBattle?.eventId ?? story.events[0].id}
          battleName={activeBattle?.battleName ?? story.events[0].war ?? story.events[0].title}
          onBattleResolved={handleBattleResolved}
          onPlaySfx={(k) => audioRef.current!.playSfx(k)}
        />
      )}

      {/* VIEW 5: ENDINGS CODEX */}
      {view === 'codex' && (
        <main className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6">
          <div className="max-w-5xl mx-auto space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2D281E] pb-4">
              <div>
                <h2 className="font-display text-2xl text-[#F2ECE0]">Endings Codex</h2>
                <div className="text-xs font-mono text-[#A89E8A] tabular-nums">
                  {discoveredEndings.length} / {totalEndingsCount} discovered across all three historical figures
                </div>
              </div>
              <div className="flex gap-1.5">
                {CHARACTER_ORDER.map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => {
                      audioRef.current!.playSfx('tap');
                      setCharacter(ch);
                    }}
                    className={`min-h-[38px] px-3 rounded-[4px] text-xs border cursor-pointer ${
                      character === ch
                        ? 'bg-[#1D1A14] border-[#D6B26E] text-[#D6B26E]'
                        : 'bg-[#14120E] border-[#2D281E] text-[#A89E8A]'
                    }`}
                  >
                    {STORY_PROFILES[ch].displayName.split(' ')[0]}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[...story.endings, story.canonEnding].map((end) => {
                const seen = discoveredSet.has(end.id);
                const req = endingRequirementLabel(end);
                const ev = story.events.find((e) => e.id === end.eventId);
                return (
                  <div
                    key={end.id}
                    className="p-4 bg-[#14120E] border border-[#2D281E] rounded-[4px] space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs font-mono text-[#D6B26E]">
                      <span>{end.type === 'canon' ? 'Historical Close' : 'Alternate Ending'}</span>
                      <span className="text-[#A89E8A]">
                        {ev ? formatHistoricalYear(ev.year) : ''}
                      </span>
                    </div>
                    <h3 className="font-display text-base text-[#F2ECE0]">
                      {seen ? end.title : '?'}
                    </h3>
                    <p className="text-xs text-[#A89E8A] leading-relaxed">
                      {seen
                        ? end.text
                        : `Unreached fate branching from "${ev?.title ?? end.eventId}".`}
                    </p>
                    {req && (
                      <div className="text-[11px] font-mono text-[#D6B26E]">Gate: {req}</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </main>
      )}

      {/* VIEW 6: CHECKSUMMED SAVE SLOTS */}
      {view === 'saves' && (
        <main className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6">
          <div className="max-w-3xl mx-auto space-y-5">
            <div className="border-b border-[#2D281E] pb-4">
              <h2 className="font-display text-2xl text-[#F2ECE0]">Save Slots</h2>
              <p className="text-xs text-[#A89E8A] mt-1">
                Every slot is sealed with an FNV-1a integrity checksum (tsbe-sim SaveSlotEnvelope).
              </p>
            </div>
            {slotNotice && (
              <div className="p-3 bg-[#1D1A14] border border-[#D6B26E] rounded-[4px] text-xs font-mono text-[#D6B26E]">
                {slotNotice}
              </div>
            )}
            <div className="space-y-3">
              {slots.map((s) => (
                <div
                  key={s.slot}
                  className="p-4 bg-[#14120E] border border-[#2D281E] rounded-[4px] flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <div className="font-display text-sm text-[#F2ECE0]">{s.label}</div>
                    <div className="text-xs font-mono text-[#A89E8A] tabular-nums mt-0.5">
                      {s.filled && s.activeCharacter
                        ? `${STORY_PROFILES[s.activeCharacter].displayName} · Ch. ${s.chapter}/${s.totalEvents} · ${s.discoveredEndings} endings`
                        : 'Empty slot'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {s.slot !== 0 && (
                      <button
                        type="button"
                        onClick={() => handleSaveToSlot(s.slot)}
                        className="min-h-[40px] px-3 rounded-[4px] bg-[#D6B26E] text-[#0A0907] text-xs font-semibold cursor-pointer"
                      >
                        Save
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!s.filled}
                      onClick={() => handleLoadFromSlot(s.slot)}
                      className="min-h-[40px] px-3 rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-xs text-[#F2ECE0] cursor-pointer disabled:opacity-40"
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      disabled={!s.filled}
                      onClick={() => handleClearSlot(s.slot)}
                      className="min-h-[40px] px-3 rounded-[4px] bg-[#1D1A14] border border-[#2D281E] text-xs text-[#A89E8A] hover:text-[#F2ECE0] cursor-pointer disabled:opacity-40"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </main>
      )}

      {/* Mobile / Android Bottom Thumb Navigation (<= 15% viewport height, >= 44px touch targets) */}
      <nav
        aria-label="Stories of Empires mobile navigation"
        className="md:hidden h-14 shrink-0 border-t border-[#2D281E] bg-[#14120E] grid grid-cols-5 px-1 py-1"
      >
        {(
          [
            { id: 'chronicle', label: 'Story', Icon: BookOpen },
            { id: 'tree', label: 'Tree', Icon: GitBranch },
            { id: 'war', label: 'War', Icon: Swords },
            { id: 'codex', label: 'Endings', Icon: Crown },
            { id: 'saves', label: 'Saves', Icon: HardDrive },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              audioRef.current!.playSfx('tap');
              if (id === 'war' && !activeBattle) {
                const firstWar = story.events.find((e) => e.war) ?? story.events[0];
                setActiveBattle({
                  eventId: firstWar.id,
                  battleName: firstWar.war ?? firstWar.title,
                });
              }
              setView(id);
            }}
            className={`min-h-[44px] rounded-[4px] flex flex-col items-center justify-center gap-0.5 text-[10px] cursor-pointer ${
              view === id ? 'bg-[#1D1A14] text-[#D6B26E]' : 'text-[#A89E8A]'
            }`}
          >
            <Icon className="w-4 h-4" />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
};

export default StoriesOfEmpiresApp;
