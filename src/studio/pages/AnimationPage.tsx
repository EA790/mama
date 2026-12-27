import React, { useMemo, useRef, useState } from 'react';
import { Pause, Play, Plus, RotateCcw, SkipBack, SkipForward, Volume2 } from 'lucide-react';
import {
  ANIMATION_MODULES_20,
  DEFAULT_FACS,
  evaluateBlendSpace2D,
  selectMotionMatch,
  solveFabrik,
  type FacsState,
} from '../animationRuntime';
import {
  DEFAULT_AUDIO_DSP_PARAMS,
  TsbeWebAudioHost,
  buildDemoMidiBytes,
  downmix51ToStereo,
  parseStandardMidi,
  type AudioDspParams,
} from '../audioEngine';
import type { AnimationState } from '../types';

export interface AnimationPageProps {
  animation: AnimationState;
  disabled: boolean;
  isTouchLayout: boolean;
  onUpdateAnimation: (patch: Partial<AnimationState>) => void;
  onUpdateBoneEuler: (boneId: number, axis: 0 | 1 | 2, deg: number) => void;
  onResetRig: () => void;
  onSolveIk: (target: [number, number, number]) => void;
  onLoadMocap: (mode: 'demo' | 'capture') => void;
  onAddKeyframe: (trackId: string, frame: number) => void;
}

type AnimSubTab = 'timeline' | 'blend' | 'rig' | 'ik' | 'mocap' | 'audio';

const CLIPS = [
  { id: 'Idle Sentinel', frames: 120, speed: 1 },
  { id: 'Walk Cycle', frames: 60, speed: 1.5 },
  { id: 'Salute', frames: 90, speed: 0.75 },
  { id: 'Inspect Turn', frames: 120, speed: 0.5 },
];

const AnimationPage: React.FC<AnimationPageProps> = ({
  animation,
  disabled,
  isTouchLayout,
  onUpdateAnimation,
  onUpdateBoneEuler,
  onResetRig,
  onSolveIk,
  onLoadMocap,
  onAddKeyframe,
}) => {
  const [subTab, setSubTab] = useState<AnimSubTab>('timeline');
  const [blendX, setBlendX] = useState(0);
  const [blendY, setBlendY] = useState(0.5);
  const [facs, setFacs] = useState<FacsState>(DEFAULT_FACS);
  const [dsp, setDsp] = useState<AudioDspParams>(DEFAULT_AUDIO_DSP_PARAMS);
  const [audioStatus, setAudioStatus] = useState<string>('Ready (Web Audio API · HRTF + DSP Rack)');

  const audioHostRef = useRef<TsbeWebAudioHost | null>(null);
  if (!audioHostRef.current) {
    audioHostRef.current = new TsbeWebAudioHost();
  }

  const demoMidi = useMemo(() => parseStandardMidi(buildDemoMidiBytes()), []);
  const blendEval = useMemo(() => evaluateBlendSpace2D(blendX, blendY), [blendX, blendY]);
  const motionMatch = useMemo(() => selectMotionMatch(blendX, blendY), [blendX, blendY]);
  const fabrikEval = useMemo(
    () =>
      solveFabrik(
        [
          [0, 1.35, 0],
          [0.25, 1.25, 0.1],
          [0.48, 1.15, 0.22],
          [0.72, 1.05, 0.34],
        ],
        animation.ikTarget,
      ),
    [animation.ikTarget],
  );
  const downmixPreview = useMemo(() => downmix51ToStereo([0.6, 0.5, 0.4, 0.2, 0.3, 0.25]), []);

  const pct = (animation.frame / Math.max(animation.totalFrames, 1)) * 100;
  const selectedBone = animation.rig.find((b) => b.id === animation.selectedBoneId) ?? animation.rig[0];
  const btnMin = isTouchLayout ? 'min-h-[44px]' : 'min-h-[28px]';

  const applyBlendCoord = (nx: number, ny: number) => {
    const cx = Number(Math.max(-1, Math.min(1, nx)).toFixed(2));
    const cy = Number(Math.max(0, Math.min(1, ny)).toFixed(2));
    setBlendX(cx);
    setBlendY(cy);
    const ev = evaluateBlendSpace2D(cx, cy);
    onUpdateAnimation({
      activeClip: `Blend: ${ev.dominantClip}`,
      speed: Number(Math.max(0.4, ev.cadenceHz / 1.2).toFixed(2)),
      playing: true,
    });
    // Drive Spine lean & Arm swing on live 3D Sentinel
    onUpdateBoneEuler(2, 0, Math.round(ev.torsoLeanDeg));
    onUpdateBoneEuler(6, 0, Math.round(ev.armSwingDeg));
    onUpdateBoneEuler(8, 0, Math.round(-ev.armSwingDeg));
  };

  const updateDsp = (patch: Partial<AudioDspParams>) => {
    const next = audioHostRef.current!.applyParams(patch);
    setDsp(next);
  };

  const handlePlaySpatial = () => {
    const ok = audioHostRef.current!.playSpatialCue(330, 0.45);
    setAudioStatus(
      ok
        ? `Played spatial 3D cue (${dsp.surroundMode.toUpperCase()} @ [${dsp.spatialX}, ${dsp.spatialY}, ${dsp.spatialZ}])`
        : 'AudioContext unavailable in this environment',
    );
  };

  const handlePlayUi = (kind: 'footstep' | 'confirm') => {
    const ok = audioHostRef.current!.playUiCue(kind);
    setAudioStatus(
      ok ? `Played dry UI cue: ${kind}` : 'AudioContext unavailable in this environment',
    );
  };

  const handlePlayMidi = () => {
    const ok = audioHostRef.current!.playMidi(demoMidi);
    setAudioStatus(
      ok
        ? `Playing SMF MIDI (${demoMidi.notes.length} notes · ${demoMidi.durationSec}s · tempo 120 BPM · running status)`
        : 'AudioContext unavailable in this environment',
    );
  };

  return (
    <div
      className={`${
        isTouchLayout ? 'h-[330px]' : 'h-[286px]'
      } shrink-0 border-t border-[#26262A] bg-[#141416] flex flex-col`}
    >
      {/* Top Transport + Sub-module Switcher (Timeline / Blend & FACS / Rig / IK / Mocap / Audio & MIDI) */}
      <div className="px-3 py-1.5 border-b border-[#26262A] flex flex-wrap items-center justify-between gap-2 bg-[#0A0A0B]">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onUpdateAnimation({ frame: 0 })}
            className={`${btnMin} px-2 rounded-[4px] bg-[#141416] border border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF] cursor-pointer disabled:opacity-45`}
            title="Rewind to frame 0"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onUpdateAnimation({ playing: !animation.playing })}
            className={`${btnMin} px-3 rounded-[4px] bg-[#1E1E22] border border-[#4A9EFF] text-[#FFFFFF] text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45`}
          >
            {animation.playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{animation.playing ? 'Pause' : 'Play'}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() =>
              onUpdateAnimation({
                frame: (Math.floor(animation.frame) + 1) % (animation.totalFrames + 1),
              })
            }
            className={`${btnMin} px-2 rounded-[4px] bg-[#141416] border border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF] cursor-pointer disabled:opacity-45`}
            title="Step +1 frame"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>

          <span className="ml-2 font-mono text-xs tabular-nums text-[#FFFFFF]">
            <span className="text-[#4A9EFF]">{String(Math.round(animation.frame)).padStart(3, '0')}</span>
            <span className="text-[#9A9AA5]"> / {animation.totalFrames}f</span>
          </span>
        </div>

        <div className="flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'timeline', label: 'Timeline' },
              { id: 'blend', label: 'Blend / FACS' },
              { id: 'rig', label: 'Rig' },
              { id: 'ik', label: 'IK / FABRIK' },
              { id: 'mocap', label: 'Mocap' },
              { id: 'audio', label: 'Audio / MIDI' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`${isTouchLayout ? 'min-h-[38px] px-2.5' : 'px-2.5 py-1'} text-xs rounded-[4px] border whitespace-nowrap cursor-pointer ${
                subTab === t.id
                  ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                  : 'bg-[#141416] border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* 1. TIMELINE & CLIPS */}
      {subTab === 'timeline' && (
        <div className="flex-1 min-h-0 flex flex-col px-3 py-2 overflow-y-auto space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto">
              {CLIPS.map((clip) => (
                <button
                  key={clip.id}
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    onUpdateAnimation({
                      activeClip: clip.id,
                      totalFrames: clip.frames,
                      speed: clip.speed,
                      frame: 0,
                      playing: true,
                    })
                  }
                  className={`px-2 py-1 text-[11px] font-mono rounded-[4px] border whitespace-nowrap cursor-pointer disabled:opacity-45 ${
                    animation.activeClip === clip.id
                      ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                      : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5]'
                  }`}
                >
                  {clip.id}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 font-mono text-[11px]">
              {[0.5, 1, 2].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  disabled={disabled}
                  onClick={() => onUpdateAnimation({ speed: spd })}
                  className={`px-2 py-0.5 rounded-[4px] border cursor-pointer disabled:opacity-45 ${
                    animation.speed === spd
                      ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                      : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5]'
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="w-36 shrink-0 font-mono text-[11px] text-[#9A9AA5]">Scrub</span>
            <input
              type="range"
              disabled={disabled}
              min={0}
              max={animation.totalFrames}
              step={1}
              value={Math.round(animation.frame)}
              onChange={(e) => onUpdateAnimation({ frame: Number(e.target.value), playing: false })}
              className="flex-1"
            />
          </div>

          <div className="space-y-1.5">
            {animation.tracks.map((track) => (
              <div key={track.id} className="flex items-center gap-2 h-7">
                <div className="w-36 shrink-0 flex items-center justify-between gap-1">
                  <span className="font-mono text-[11px] text-[#FFFFFF] truncate">{track.name}</span>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onAddKeyframe(track.id, Math.round(animation.frame))}
                    title="Insert keyframe at playhead"
                    className="p-0.5 text-[#9A9AA5] hover:text-[#4A9EFF] cursor-pointer disabled:opacity-45"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
                <div className="relative flex-1 h-6 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] overflow-hidden">
                  <div
                    className="absolute top-0 bottom-0 w-[1px] bg-[#4A9EFF] pointer-events-none"
                    style={{ left: `${pct}%` }}
                  />
                  {track.keys.map((k) => (
                    <button
                      key={k}
                      type="button"
                      disabled={disabled}
                      onClick={() => onUpdateAnimation({ frame: k, playing: false })}
                      title={`Jump to frame ${k} (${track.interp})`}
                      className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-[#4A9EFF] border border-[#0A0A0B] cursor-pointer"
                      style={{ left: `${(k / Math.max(animation.totalFrames, 1)) * 100}%` }}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2. 2D BLEND SPACE + MOTION MATCHING + FACS */}
      {subTab === 'blend' && (
        <div className="flex-1 min-h-0 p-3 overflow-y-auto grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* Interactive 2D Locomotion Blend Pad */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#FFFFFF]">2D Blend Space</span>
              <span className="font-mono text-[11px] text-[#4A9EFF]">
                {ANIMATION_MODULES_20.length} modules
              </span>
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between text-[11px] font-mono">
                <span className="text-[#9A9AA5]">Strafe X</span>
                <span className="text-[#FFFFFF] tabular-nums">{blendX.toFixed(2)}</span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={-1}
                max={1}
                step={0.05}
                value={blendX}
                onChange={(e) => applyBlendCoord(parseFloat(e.target.value), blendY)}
                className="w-full"
              />
              <div className="flex justify-between text-[11px] font-mono">
                <span className="text-[#9A9AA5]">Forward Speed Y</span>
                <span className="text-[#FFFFFF] tabular-nums">{blendY.toFixed(2)}</span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={0}
                max={1}
                step={0.05}
                value={blendY}
                onChange={(e) => applyBlendCoord(blendX, parseFloat(e.target.value))}
                className="w-full"
              />
            </div>
            <div className="flex flex-wrap gap-1 pt-0.5">
              {[
                { label: 'Idle', x: 0, y: 0 },
                { label: 'Walk', x: 0, y: 0.5 },
                { label: 'Run', x: 0, y: 1 },
                { label: 'Strafe L', x: -1, y: 0 },
                { label: 'Strafe R', x: 1, y: 0 },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  disabled={disabled}
                  onClick={() => applyBlendCoord(p.x, p.y)}
                  className={`${isTouchLayout ? 'min-h-[36px] px-2.5' : 'px-2 py-0.5'} text-[11px] font-mono rounded-[4px] bg-[#0A0A0B] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] cursor-pointer disabled:opacity-45`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Blend Weights + Motion Matching */}
          <div className="p-2.5 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] font-mono text-[11px] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[#4A9EFF]">Dominant: {blendEval.dominantClip}</span>
              <span className="text-[#9A9AA5]">{blendEval.cadenceHz} Hz</span>
            </div>
            <div className="space-y-1">
              {blendEval.weights.map((w) => (
                <div key={w.name} className="flex items-center gap-2">
                  <span className="w-20 text-[#9A9AA5] truncate">{w.name}</span>
                  <div className="flex-1 h-1.5 bg-[#141416] rounded-[2px] overflow-hidden">
                    <div
                      className="h-full bg-[#4A9EFF]"
                      style={{ width: `${Math.round(w.weight * 100)}%` }}
                    />
                  </div>
                  <span className="w-10 text-right text-[#FFFFFF] tabular-nums">
                    {Math.round(w.weight * 100)}%
                  </span>
                </div>
              ))}
            </div>
            <div className="pt-1 border-t border-[#26262A] text-[#9A9AA5]">
              Motion Match: <span className="text-[#FFFFFF]">{motionMatch.clip}</span> · f{motionMatch.frame} (cost {motionMatch.cost})
            </div>
          </div>

          {/* FACS Facial Action Units */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#FFFFFF]">FACS Action Units</div>
            {(
              [
                { key: 'au1InnerBrow', label: 'AU1 Inner Brow' },
                { key: 'au4BrowLower', label: 'AU4 Brow Lower' },
                { key: 'au12Smile', label: 'AU12 Smile' },
                { key: 'au26JawDrop', label: 'AU26 Jaw Drop' },
              ] as const
            ).map(({ key, label }) => (
              <div key={key} className="space-y-0.5">
                <div className="flex justify-between text-[11px] font-mono">
                  <span className="text-[#9A9AA5]">{label}</span>
                  <span className="text-[#FFFFFF] tabular-nums">{Math.round(facs[key] * 100)}%</span>
                </div>
                <input
                  type="range"
                  disabled={disabled}
                  min={0}
                  max={1}
                  step={0.05}
                  value={facs[key]}
                  onChange={(e) => setFacs((prev) => ({ ...prev, [key]: parseFloat(e.target.value) }))}
                  className="w-full"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3. RIG ARMATURE */}
      {subTab === 'rig' && (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div className="w-44 shrink-0 border-r border-[#26262A] p-2 overflow-y-auto space-y-1 bg-[#0A0A0B]">
            {animation.rig.map((bone) => (
              <button
                key={bone.id}
                type="button"
                onClick={() => onUpdateAnimation({ selectedBoneId: bone.id })}
                className={`w-full text-left px-2 py-1.5 rounded-[4px] font-mono text-[11px] border cursor-pointer ${
                  bone.id === animation.selectedBoneId
                    ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-[#141416] border-[#26262A] text-[#9A9AA5]'
                }`}
              >
                {bone.parent !== null ? '└ ' : ''}
                {bone.name}
              </button>
            ))}
          </div>
          {selectedBone && (
            <div className="flex-1 p-3 overflow-y-auto space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs font-medium text-[#FFFFFF]">{selectedBone.name}</span>
                  <span className="ml-2 font-mono text-[11px] text-[#9A9AA5]">
                    len {selectedBone.length}m
                  </span>
                </div>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={onResetRig}
                  className="px-2.5 py-1 text-[11px] bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] rounded-[4px] text-[#FFFFFF] flex items-center gap-1 cursor-pointer disabled:opacity-45"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset Pose</span>
                </button>
              </div>
              {(['Euler X (deg)', 'Euler Y (deg)', 'Euler Z (deg)'] as const).map((label, axis) => (
                <div key={label} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-[#9A9AA5]">{label}</span>
                    <span className="font-mono text-[11px] tabular-nums text-[#FFFFFF]">
                      {selectedBone.eulerDeg[axis].toFixed(0)}°
                    </span>
                  </div>
                  <input
                    type="range"
                    disabled={disabled}
                    min={-90}
                    max={90}
                    step={1}
                    value={selectedBone.eulerDeg[axis]}
                    onChange={(e) =>
                      onUpdateBoneEuler(selectedBone.id, axis as 0 | 1 | 2, Number(e.target.value))
                    }
                    className="w-full"
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4. TWO-BONE ANALYTICAL IK + MULTI-JOINT FABRIK */}
      {subTab === 'ik' && (
        <div className="flex-1 min-h-0 p-3 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <div className="text-xs font-medium text-[#FFFFFF]">Analytic Two-Bone + FABRIK IK Target</div>
            {(['Target X', 'Target Y', 'Target Z'] as const).map((label, idx) => (
              <div key={label} className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#9A9AA5]">{label}</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#FFFFFF]">
                    {animation.ikTarget[idx].toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  disabled={disabled}
                  min={idx === 1 ? 0.3 : -1.2}
                  max={idx === 1 ? 2.2 : 1.2}
                  step={0.05}
                  value={animation.ikTarget[idx]}
                  onChange={(e) => {
                    const next = [...animation.ikTarget] as [number, number, number];
                    next[idx] = parseFloat(e.target.value);
                    onSolveIk(next);
                  }}
                  className="w-full"
                />
              </div>
            ))}
          </div>
          <div className="p-3 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] font-mono text-[11px] space-y-1.5">
            <div className="text-[#4A9EFF]">Two-Bone Analytic (l1=0.55, l2=0.52)</div>
            <div className="text-[#9A9AA5]">
              Mid: <span className="text-[#FFFFFF]">[{animation.ikResult.mid.join(', ')}]</span> · End:{' '}
              <span className="text-[#FFFFFF]">[{animation.ikResult.end.join(', ')}]</span>
            </div>
            <div className="text-[#9A9AA5]">
              Error: <span className="text-[#FFFFFF]">{animation.ikResult.error}m</span> ·{' '}
              <span className="text-[#4A9EFF]">
                {animation.ikResult.reachable ? 'Reachable' : 'Clamped max reach'}
              </span>
            </div>
            <div className="pt-1.5 border-t border-[#26262A] text-[#4A9EFF]">
              FABRIK 4-Joint Chain ({fabrikEval.joints.length} joints)
            </div>
            <div className="text-[#9A9AA5]">
              Tip: <span className="text-[#FFFFFF]">[{fabrikEval.joints[3].join(', ')}]</span> · Err:{' '}
              <span className="text-[#FFFFFF]">{fabrikEval.error}m</span>
            </div>
          </div>
        </div>
      )}

      {/* 5. MOCAP SOLVER */}
      {subTab === 'mocap' && (
        <div className="flex-1 min-h-0 p-3 overflow-y-auto flex flex-col sm:flex-row items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="text-xs font-medium text-[#FFFFFF]">Motion Capture Solver (mocap_tools)</div>
            <p className="text-xs text-[#9A9AA5] max-w-md">
              Load a synthetic 33-landmark skeleton take or record a procedural mocap capture clip and bake keyframes to the Timeline.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                disabled={disabled}
                onClick={() => onLoadMocap('demo')}
                className={`${btnMin} px-3 text-xs bg-[#1E1E22] border border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45`}
              >
                Load Demo Mocap Clip
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onLoadMocap('capture')}
                className={`${btnMin} px-3 text-xs bg-[#0A0A0B] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45`}
              >
                Capture Landmark Take
              </button>
            </div>
          </div>
          <div className="w-full sm:w-64 p-3 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] font-mono text-[11px] space-y-1">
            {animation.mocap ? (
              <>
                <div className="text-[#4A9EFF]">{animation.mocap.name}</div>
                <div className="text-[#FFFFFF]">
                  {animation.mocap.frames} frames @ {animation.mocap.fps} fps
                </div>
                <div className="text-[#9A9AA5]">
                  {animation.mocap.landmarks} landmarks · {Math.round(animation.mocap.confidence * 100)}% conf
                </div>
              </>
            ) : (
              <div className="text-[#9A9AA5]">No mocap clip loaded yet.</div>
            )}
          </div>
        </div>
      )}

      {/* 6. LIVE WEB AUDIO DSP + SPATIAL HRTF + STANDARD MIDI */}
      {subTab === 'audio' && (
        <div className="flex-1 min-h-0 p-3 overflow-y-auto grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* Playback Triggers + Surround Mode */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#FFFFFF]">
              <Volume2 className="w-3.5 h-3.5 text-[#4A9EFF]" />
              <span>Spatial &amp; UI Audio Bridge</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={disabled}
                onClick={handlePlaySpatial}
                className={`${btnMin} px-2.5 text-xs bg-[#1E1E22] border border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45`}
              >
                Spatial 3D Cue
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => handlePlayUi('footstep')}
                className={`${btnMin} px-2.5 text-xs bg-[#0A0A0B] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45`}
              >
                Footstep
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => handlePlayUi('confirm')}
                className={`${btnMin} px-2.5 text-xs bg-[#0A0A0B] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45`}
              >
                UI Confirm
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={handlePlayMidi}
                className={`${btnMin} px-2.5 text-xs bg-[#1E1E22] border border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45`}
              >
                Play MIDI ({demoMidi.notes.length} notes)
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {(['stereo', 'hrtf', 'ambisonics', '5.1', '7.1'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={disabled}
                  onClick={() => updateDsp({ surroundMode: mode })}
                  className={`px-2 py-0.5 text-[11px] font-mono rounded-[4px] border cursor-pointer disabled:opacity-45 ${
                    dsp.surroundMode === mode
                      ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                      : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5]'
                  }`}
                >
                  {mode.toUpperCase()}
                </button>
              ))}
            </div>
            <div className="font-mono text-[11px] text-[#9A9AA5] truncate" title={audioStatus}>
              {audioStatus}
            </div>
          </div>

          {/* DSP Rack (EQ / Bass Boost / Reverb) */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#FFFFFF]">DSP Rack (audio_dsp.rs)</div>
            <div className="space-y-0.5">
              <div className="flex justify-between text-[11px] font-mono">
                <span className="text-[#9A9AA5]">Bass Boost</span>
                <span className="text-[#FFFFFF] tabular-nums">{dsp.bassBoostDb.toFixed(1)} dB</span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={-6}
                max={12}
                step={0.5}
                value={dsp.bassBoostDb}
                onChange={(e) => updateDsp({ bassBoostDb: parseFloat(e.target.value) })}
                className="w-full"
              />
            </div>
            <div className="space-y-0.5">
              <div className="flex justify-between text-[11px] font-mono">
                <span className="text-[#9A9AA5]">EQ High Shelf</span>
                <span className="text-[#FFFFFF] tabular-nums">{dsp.eqHighDb.toFixed(1)} dB</span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={-12}
                max={12}
                step={0.5}
                value={dsp.eqHighDb}
                onChange={(e) => updateDsp({ eqHighDb: parseFloat(e.target.value) })}
                className="w-full"
              />
            </div>
            <div className="space-y-0.5">
              <div className="flex justify-between text-[11px] font-mono">
                <span className="text-[#9A9AA5]">Reverb Wet Mix</span>
                <span className="text-[#FFFFFF] tabular-nums">{Math.round(dsp.reverbMix * 100)}%</span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={0}
                max={0.85}
                step={0.05}
                value={dsp.reverbMix}
                onChange={(e) => updateDsp({ reverbMix: parseFloat(e.target.value) })}
                className="w-full"
              />
            </div>
          </div>

          {/* Spatial Coordinates + Driver Matrix */}
          <div className="p-2.5 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] font-mono text-[11px] space-y-1.5">
            <div className="text-[#4A9EFF]">HRTF Source Position</div>
            <div className="space-y-0.5">
              <div className="flex justify-between">
                <span className="text-[#9A9AA5]">Spatial X</span>
                <span className="text-[#FFFFFF] tabular-nums">{dsp.spatialX.toFixed(1)}m</span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={-3}
                max={3}
                step={0.2}
                value={dsp.spatialX}
                onChange={(e) => updateDsp({ spatialX: parseFloat(e.target.value) })}
                className="w-full"
              />
            </div>
            <div className="space-y-0.5">
              <div className="flex justify-between">
                <span className="text-[#9A9AA5]">Spatial Z</span>
                <span className="text-[#FFFFFF] tabular-nums">{dsp.spatialZ.toFixed(1)}m</span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={-3}
                max={3}
                step={0.2}
                value={dsp.spatialZ}
                onChange={(e) => updateDsp({ spatialZ: parseFloat(e.target.value) })}
                className="w-full"
              />
            </div>
            <div className="pt-1 border-t border-[#26262A] text-[#9A9AA5]">
              Drivers: cpal · Oboe/AAudio · WebAudio · 5.1→2.0 [{downmixPreview[0].toFixed(2)}, {downmixPreview[1].toFixed(2)}]
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AnimationPage;
