import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AboutUpdatesSection } from './AboutUpdatesSection';
import * as tauriBridge from '../services/tauriBridge';

describe('AboutUpdatesSection', () => {
  it('renders app version, commit SHA, blocked install safety notice, changelog, and handles log folder errors', async () => {
    const spyLogs = vi
      .spyOn(tauriBridge, 'openLogsFolder')
      .mockRejectedValueOnce(new Error('Explorer launch failed'));

    render(
      <AboutUpdatesSection
        appMeta={{ version: '0.2.0', commitSha: 'abc1234', logDir: 'C:\\logs' }}
        updateInfo={{
          available: true,
          currentVersion: '0.2.0',
          latestVersion: '0.2.1',
          body: 'Fix Smite indicator timing',
        }}
        checkingUpdate={false}
        installingUpdate={false}
        stagingUpdate={false}
        stagedUpdateVersion={null}
        updateMode="manual"
        updateError={null}
        canInstallUpdateSafely={false}
        isTauri
        onUpdateModeChange={vi.fn()}
        onCheckUpdate={vi.fn(async () => {})}
        onInstallUpdate={vi.fn(async () => {})}
        onStageUpdate={vi.fn(async () => {})}
      />
    );

    expect(screen.getByText('v0.2.0')).toBeInTheDocument();
    expect(screen.getByText('build abc1234')).toBeInTheDocument();
    expect(screen.getByText(/Update available: v0\.2\.1/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Update Mode')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stage for Quit' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Install & Restart' })).toBeDisabled();
    expect(screen.getByText(/paused during Champ Select/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'View Changelog' }));
    expect(
      await screen.findByText(/Tauri v2 Auto-Updater with In-Game Safety Gate/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open Logs Folder' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Explorer launch failed');
    spyLogs.mockRestore();
  });

  it('surfaces patch-pack staleness badge and checks remote signed packs on click', async () => {
    const onCheckRemotePatchPack = vi.fn().mockResolvedValue({
      updated: false,
      message: 'Already on latest signed patch pack (16.23.1).',
      status: {
        patch: '16.23.1',
        issuedAt: '2026-11-27T20:30:00Z',
        verified: true,
        metaVerified: true,
        source: 'embedded',
        fallbackReason: null,
        payload: {
          objectiveTimings: {
            scuttleInitialSec: 175,
            dragonFirstSpawnSec: 300,
            dragonRespawnSec: 300,
            elderRespawnSec: 360,
            voidgrubsSpawnSec: 480,
            voidgrubsDespawnSec: 885,
            heraldSpawnSec: 900,
            heraldDespawnSec: 1185,
            baronSpawnSec: 1200,
            baronRespawnSec: 360,
          },
          smiteThresholds: {
            baseDamage: 600,
            unleashedDamage: 1000,
            primalDamage: 1400,
            unleashedStacks: 20,
            primalStacks: 35,
          },
          metaTierOverrides: [],
        },
      },
    });

    render(
      <AboutUpdatesSection
        appMeta={{ version: '2.2.0', commitSha: 'abc1234', logDir: 'C:\\logs' }}
        updateInfo={null}
        checkingUpdate={false}
        installingUpdate={false}
        stagingUpdate={false}
        stagedUpdateVersion={null}
        updateMode="manual"
        updateError={null}
        canInstallUpdateSafely
        isTauri
        ddragonPatch="16.24.1"
        patchPackStatus={{
          patch: '16.23.1',
          issuedAt: '2026-11-27T20:30:00Z',
          verified: true,
          metaVerified: true,
          source: 'embedded',
          fallbackReason: null,
          payload: {
            objectiveTimings: {
              scuttleInitialSec: 175,
              dragonFirstSpawnSec: 300,
              dragonRespawnSec: 300,
              elderRespawnSec: 360,
              voidgrubsSpawnSec: 480,
              voidgrubsDespawnSec: 885,
              heraldSpawnSec: 900,
              heraldDespawnSec: 1185,
              baronSpawnSec: 1200,
              baronRespawnSec: 360,
            },
            smiteThresholds: {
              baseDamage: 600,
              unleashedDamage: 1000,
              primalDamage: 1400,
              unleashedStacks: 20,
              primalStacks: 35,
            },
            metaTierOverrides: [],
          },
        }}
        onUpdateModeChange={vi.fn()}
        onCheckUpdate={vi.fn(async () => {})}
        onInstallUpdate={vi.fn(async () => {})}
        onStageUpdate={vi.fn(async () => {})}
        onCheckRemotePatchPack={onCheckRemotePatchPack}
      />
    );

    expect(screen.getByText('Patch 16.24.1 pack pending')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check Remote Pack' }));
    expect(onCheckRemotePatchPack).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText('Already on latest signed patch pack (16.23.1).')
    ).toBeInTheDocument();
  });
});
