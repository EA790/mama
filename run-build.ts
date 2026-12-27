#!/usr/bin/env tsx
/**
 * TSBE Phase A4 — One-Click Export Pipeline (`run-build.ts`).
 *
 * Orchestrates validated, signed builds for all four release targets:
 *   1. Android APK (signed, Capacitor + NDK + apksigner verify)
 *   2. Android AAB (Play Store bundle, jarsigner verify)
 *   3. Windows EXE (Tauri NSIS/MSI)
 *   4. Linux AppImage (Tauri AppImage)
 *
 * Usage:
 *   npx tsx run-build.ts --target all --dry-run
 *   npx tsx run-build.ts --target apk
 *   npx tsx run-build.ts --target aab
 *   npx tsx run-build.ts --target exe
 *   npx tsx run-build.ts --target appimage
 *
 * Signing credentials are read exclusively from environment variables
 * (`TSBE_KEYSTORE_PATH`, `TSBE_KEYSTORE_ALIAS`, `TSBE_KEYSTORE_PASS`,
 * `TSBE_KEY_PASS`) and are never hardcoded.
 */

import { execSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  validateStoryCollection,
  type StoryPackRecord,
} from './src/studio/contentValidator';

export type ExportTarget = 'apk' | 'aab' | 'exe' | 'appimage';

export interface TargetBuildStep {
  label: string;
  command: string;
  requiredBinaries: string[];
  requiredEnv?: string[];
}

export interface TargetBuildPlan {
  target: ExportTarget;
  title: string;
  packagingStack: string;
  outputArtifact: string;
  verificationCommand: string;
  steps: TargetBuildStep[];
  missingBinaries: string[];
  missingSigningEnv: string[];
  readyOnCurrentHost: boolean;
}

export interface ExportManifest {
  engine: 'TSBE';
  app: 'Stories of Empires';
  generatedAt: string;
  dryRun: boolean;
  contentValidation: {
    ok: boolean;
    storiesChecked: number;
    totalEvents: number;
    totalEndings: number;
    issuesCount: number;
  };
  webBundle: {
    built: boolean;
    fileCount: number;
    manifestSha256: string;
  };
  targets: TargetBuildPlan[];
}

function binaryExists(bin: string): boolean {
  const probe = spawnSync('which', [bin], { stdio: 'ignore' });
  return probe.status === 0;
}

export function validateStoriesPreFlight(rootDir: string) {
  const storyFiles = ['alexander.json', 'napoleon.json', 'muhammad_ali.json'];
  const packs: StoryPackRecord[] = storyFiles.map((file) => {
    const fullPath = path.join(rootDir, 'data', 'stories', file);
    return JSON.parse(fs.readFileSync(fullPath, 'utf8')) as StoryPackRecord;
  });
  return validateStoryCollection(packs);
}

export function planExportTargets(
  requested: ExportTarget[],
  env: NodeJS.ProcessEnv = process.env,
): TargetBuildPlan[] {
  const specs: Record<ExportTarget, Omit<TargetBuildPlan, 'missingBinaries' | 'missingSigningEnv' | 'readyOnCurrentHost'>> = {
    apk: {
      target: 'apk',
      title: 'Android APK (Signed)',
      packagingStack: 'Capacitor + Android NDK + Gradle + apksigner',
      outputArtifact: 'android/app/build/outputs/apk/release/app-release.apk',
      verificationCommand: 'apksigner verify --verbose android/app/build/outputs/apk/release/app-release.apk',
      steps: [
        {
          label: 'Sync web bundle into Capacitor Android project',
          command: 'npx cap sync android',
          requiredBinaries: ['node', 'npx'],
        },
        {
          label: 'Compile native NDK libraries & signed release APK',
          command:
            'cd android && ./gradlew assembleRelease -Pandroid.injected.signing.store.file="$TSBE_KEYSTORE_PATH" -Pandroid.injected.signing.key.alias="$TSBE_KEYSTORE_ALIAS"',
          requiredBinaries: ['javac'],
          requiredEnv: ['TSBE_KEYSTORE_PATH', 'TSBE_KEYSTORE_ALIAS', 'TSBE_KEYSTORE_PASS'],
        },
        {
          label: 'Verify APK v2/v3 signature',
          command: 'apksigner verify --verbose android/app/build/outputs/apk/release/app-release.apk',
          requiredBinaries: ['apksigner'],
        },
      ],
    },
    aab: {
      target: 'aab',
      title: 'Android AAB (Play Store)',
      packagingStack: 'Capacitor + Android NDK + Gradle Bundle',
      outputArtifact: 'android/app/build/outputs/bundle/release/app-release.aab',
      verificationCommand: 'jarsigner -verify -verbose -certs android/app/build/outputs/bundle/release/app-release.aab',
      steps: [
        {
          label: 'Sync web bundle into Capacitor Android project',
          command: 'npx cap sync android',
          requiredBinaries: ['node', 'npx'],
        },
        {
          label: 'Build signed Play Store App Bundle (.aab)',
          command:
            'cd android && ./gradlew bundleRelease -Pandroid.injected.signing.store.file="$TSBE_KEYSTORE_PATH" -Pandroid.injected.signing.key.alias="$TSBE_KEYSTORE_ALIAS"',
          requiredBinaries: ['javac'],
          requiredEnv: ['TSBE_KEYSTORE_PATH', 'TSBE_KEYSTORE_ALIAS', 'TSBE_KEYSTORE_PASS'],
        },
        {
          label: 'Verify AAB signature certificate chain',
          command: 'jarsigner -verify -verbose -certs android/app/build/outputs/bundle/release/app-release.aab',
          requiredBinaries: ['jarsigner'],
        },
      ],
    },
    exe: {
      target: 'exe',
      title: 'Windows EXE (Desktop)',
      packagingStack: 'Tauri v2 + Rust Core + C++ PBR Renderer (NSIS/MSI)',
      outputArtifact: '_engine/TSBE/desktop/target/x86_64-pc-windows-msvc/release/bundle/nsis/Stories_of_Empires_2.1.0_x64-setup.exe',
      verificationCommand: 'signtool verify /pa Stories_of_Empires_2.1.0_x64-setup.exe',
      steps: [
        {
          label: 'Compile TSBE Rust/C++ core & bundle Windows NSIS installer',
          command:
            'cargo tauri build --config _stories_of_empires/desktop/tauri.conf.json --target x86_64-pc-windows-msvc --bundles nsis,msi',
          requiredBinaries: ['cargo'],
        },
      ],
    },
    appimage: {
      target: 'appimage',
      title: 'Linux AppImage (Desktop)',
      packagingStack: 'Tauri v2 + Rust Core + C++ PBR Renderer (AppImage)',
      outputArtifact: '_stories_of_empires/desktop/target/release/bundle/appimage/Stories_of_Empires_2.1.0_amd64.AppImage',
      verificationCommand: 'sha256sum _stories_of_empires/desktop/target/release/bundle/appimage/Stories_of_Empires_2.1.0_amd64.AppImage',
      steps: [
        {
          label: 'Compile TSBE Rust/C++ core & bundle Linux AppImage',
          command:
            'cargo tauri build --config _stories_of_empires/desktop/tauri.conf.json --bundles appimage',
          requiredBinaries: ['cargo'],
        },
      ],
    },
  };

  return requested.map((t) => {
    const spec = specs[t];
    const reqBins = Array.from(new Set(spec.steps.flatMap((s) => s.requiredBinaries)));
    const reqEnv = Array.from(new Set(spec.steps.flatMap((s) => s.requiredEnv ?? [])));
    const missingBinaries = reqBins.filter((b) => !binaryExists(b));
    const missingSigningEnv = reqEnv.filter((k) => !env[k] || !env[k]!.trim());
    return {
      ...spec,
      missingBinaries,
      missingSigningEnv,
      readyOnCurrentHost: missingBinaries.length === 0 && missingSigningEnv.length === 0,
    };
  });
}

function hashDistDirectory(distDir: string): { fileCount: number; manifestSha256: string } {
  if (!fs.existsSync(distDir)) {
    return { fileCount: 0, manifestSha256: '' };
  }
  const hasher = crypto.createHash('sha256');
  let fileCount = 0;

  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name !== 'build-manifest.json') {
        const rel = path.relative(distDir, full);
        const bytes = fs.readFileSync(full);
        hasher.update(rel);
        hasher.update(bytes);
        fileCount += 1;
      }
    }
  };
  walk(distDir);
  return { fileCount, manifestSha256: hasher.digest('hex') };
}

export function runOneClickExport(options: {
  rootDir?: string;
  targets?: ExportTarget[];
  dryRun?: boolean;
  skipWebBuild?: boolean;
} = {}): ExportManifest {
  const rootDir = options.rootDir ?? process.cwd();
  const targets = options.targets ?? ['apk', 'aab', 'exe', 'appimage'];
  const dryRun = options.dryRun ?? false;

  // 1. Pre-flight: Validate all 94 Stories of Empires events before packaging
  const validation = validateStoriesPreFlight(rootDir);
  if (!validation.ok || validation.totalEvents < 94) {
    throw new Error(
      `Export blocked: tsbe-content validation failed (${validation.totalEvents} events, ${validation.issues.length} issues)`,
    );
  }

  // 2. Build production web bundle (shared by Capacitor Android + Tauri Desktop)
  let webBuilt = false;
  const distDir = path.join(rootDir, 'dist');
  if (!options.skipWebBuild) {
    execSync('npm run build', { cwd: rootDir, stdio: 'pipe' });
    webBuilt = true;
  } else {
    webBuilt = fs.existsSync(distDir);
  }

  const distHash = hashDistDirectory(distDir);
  const plans = planExportTargets(targets);

  // 3. Execute native packagers unless dry-run
  if (!dryRun) {
    for (const plan of plans) {
      if (!plan.readyOnCurrentHost) {
        throw new Error(
          `Cannot build ${plan.target} on this host: missing binaries=[${plan.missingBinaries.join(', ')}] missing env=[${plan.missingSigningEnv.join(', ')}]`,
        );
      }
      for (const step of plan.steps) {
        execSync(step.command, { cwd: rootDir, stdio: 'inherit' });
      }
    }
  }

  const manifest: ExportManifest = {
    engine: 'TSBE',
    app: 'Stories of Empires',
    generatedAt: new Date().toISOString(),
    dryRun,
    contentValidation: {
      ok: validation.ok,
      storiesChecked: validation.storiesChecked,
      totalEvents: validation.totalEvents,
      totalEndings: validation.totalEndings,
      issuesCount: validation.issues.length,
    },
    webBundle: {
      built: webBuilt,
      fileCount: distHash.fileCount,
      manifestSha256: distHash.manifestSha256,
    },
    targets: plans,
  };

  if (fs.existsSync(distDir)) {
    fs.writeFileSync(path.join(distDir, 'build-manifest.json'), JSON.stringify(manifest, null, 2));
  }
  return manifest;
}

// CLI entrypoint
const isDirectExecution =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run') || args.includes('--verify');
  const skipWebBuild = args.includes('--skip-web');
  const targetIdx = args.indexOf('--target');
  const rawTarget = targetIdx !== -1 ? args[targetIdx + 1] : 'all';
  const allTargets: ExportTarget[] = ['apk', 'aab', 'exe', 'appimage'];
  const requested: ExportTarget[] =
    rawTarget === 'all' || !rawTarget
      ? allTargets
      : (rawTarget.split(',').filter((x): x is ExportTarget =>
          (allTargets as string[]).includes(x),
        ) as ExportTarget[]);

  try {
    const manifest = runOneClickExport({ targets: requested, dryRun, skipWebBuild });
    console.log(
      `[TSBE Export] Content OK (${manifest.contentValidation.totalEvents} events, ${manifest.contentValidation.totalEndings} endings) · Web bundle ${manifest.webBundle.fileCount} files (sha256 ${manifest.webBundle.manifestSha256.slice(0, 12)}…)`,
    );
    for (const t of manifest.targets) {
      const status = t.readyOnCurrentHost
        ? 'READY'
        : `HOST-TOOLCHAIN-MISSING (bins: ${t.missingBinaries.join(', ') || 'none'}; env: ${t.missingSigningEnv.join(', ') || 'none'})`;
      console.log(`  - ${t.target.toUpperCase()} (${t.title}): ${status}`);
      console.log(`      output: ${t.outputArtifact}`);
      console.log(`      verify: ${t.verificationCommand}`);
    }
  } catch (err) {
    console.error(`[TSBE Export] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
