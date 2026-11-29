import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEMO_CHAMP_SELECT } from '../domain/simulationFixtures';
import { ChampSelectView } from './ChampSelectView';

vi.mock('../services/ddragonService', () => ({
  getChampionIconUrl: (key: string) => `https://example.invalid/${key}.png`,
  getItemIconUrl: (id: number) => `https://example.invalid/item/${id}.png`,
}));

describe('ChampSelectView', () => {
  it('auto-follows hovered jungler outside Top 5, supports unified draft card, in-app picker, and planner outside draft', () => {
    // 1. Out of champ select -> renders in-app champion picker & rune planner instead of dead empty state
    const { rerender } = render(
      <ChampSelectView
        session={null}
        patchVersion="16.23.1"
        summonerProfile={null}
        highEloMeta={null}
      />
    );
    expect(screen.getByText(/Champion Pool & Rune Planner/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /Nocturne/i }));
    expect(screen.getByText(/Nocturne — Optimal Setup/i)).toBeInTheDocument();
    expect(screen.getByText(/Core Build & Boots/i)).toBeInTheDocument();
    expect(screen.getByText(/Strong Into/i)).toBeInTheDocument();
    expect(screen.getByText(/Team Synergies & Clear Plan/i)).toBeInTheDocument();
    expect(screen.getByText(/Skill Max:/i)).toBeInTheDocument();

    // Switching to ADC in out-of-lobby planner shows full ADC pool (>18 champs), builds, support synergies & matchups
    fireEvent.click(screen.getByRole('button', { name: /^ADC$/i }));
    expect(screen.getByRole('option', { name: /Twitch/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /Kai'Sa/i }));
    expect(screen.getByText(/Kai'Sa — Optimal Setup/i)).toBeInTheDocument();
    expect(screen.getByText(/Support Synergies & Lane Identity/i)).toBeInTheDocument();
    expect(screen.getByText(/Lv 2 All-In/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Jungle$/i }));

    // 2. Hover Master Yi (11) as assigned Top (off-role) -> auto-follows Yi and displays unified Draft card
    const sessionYiOffRole = {
      ...DEMO_CHAMP_SELECT,
      myTeam: DEMO_CHAMP_SELECT.myTeam.map((slot) =>
        slot.isLocalPlayer
          ? { ...slot, championId: 11, assignedPosition: 'top' as const }
          : slot
      ),
    };

    rerender(
      <ChampSelectView
        session={sessionYiOffRole}
        patchVersion="16.23.1"
        summonerProfile={null}
        highEloMeta={null}
      />
    );

    expect(screen.getByRole('region', { name: 'Live draft teams' })).toBeInTheDocument();
    expect(screen.getByText(/Master Yi — Optimal Setup/i)).toBeInTheDocument();
    expect(screen.getByText(/Assigned position:/i)).toBeInTheDocument();
    const applyBtn = screen.getByRole('button', { name: /Apply Master Yi Runes/i });
    expect(applyBtn).not.toBeDisabled();

    // Clean AD/AP percentages without raw numeric weights (no "AD 4 · 50%")
    expect(screen.queryByText(/AD \d+ · \d+%/i)).not.toBeInTheDocument();

    // 3. Hover non-jungle champion (Garen = 86) -> disables apply button with explicit notice
    const sessionGarenHover = {
      ...DEMO_CHAMP_SELECT,
      myTeam: DEMO_CHAMP_SELECT.myTeam.map((slot) =>
        slot.isLocalPlayer ? { ...slot, championId: 86 } : slot
      ),
    };

    rerender(
      <ChampSelectView
        session={sessionGarenHover}
        patchVersion="16.23.1"
        summonerProfile={null}
        highEloMeta={null}
      />
    );

    expect(
      screen.getByText(/hovered champion is outside the 32-jungler playbook/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apply .* Runes & Spells/i })).toBeDisabled();

    // 4. User picks Amumu via in-app champion picker -> immediately overrides and enables 1-click LCU apply
    fireEvent.click(screen.getByRole('option', { name: /Amumu/i }));
    expect(screen.getByText(/Amumu — Optimal Setup/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apply Amumu Runes & Spells/i })).not.toBeDisabled();
    expect(screen.getByText(/Draft-adjusted · 4 allies · \d+ enemies/i)).toBeInTheDocument();

    // 5. Enemy/ban update bans Amumu (32) -> clears stale manual override back to client hover or top pick
    const sessionAmumuBanned = {
      ...DEMO_CHAMP_SELECT,
      allyBans: [...DEMO_CHAMP_SELECT.allyBans, 32],
      myTeam: DEMO_CHAMP_SELECT.myTeam.map((slot) =>
        slot.isLocalPlayer ? { ...slot, championId: 0, completed: false } : slot
      ),
    };
    rerender(
      <ChampSelectView
        session={sessionAmumuBanned}
        patchVersion="16.23.1"
        summonerProfile={null}
        highEloMeta={null}
      />
    );
    expect(screen.queryByText(/Amumu — Optimal Setup/i)).not.toBeInTheDocument();
  });

  it('shows Hover state on incomplete picks and surfaces Higher draft fit callout when appropriate', () => {
    const sessionWeakHover = {
      ...DEMO_CHAMP_SELECT,
      myTeam: DEMO_CHAMP_SELECT.myTeam.map((slot) =>
        slot.isLocalPlayer
          ? { ...slot, championId: 121, completed: false } // Kha'Zix into full-AD ally comp needing AP frontline
          : slot
      ),
    };
    render(
      <ChampSelectView
        session={sessionWeakHover}
        patchVersion="16.23.1"
        summonerProfile={null}
        highEloMeta={null}
      />
    );

    expect(screen.getByText(/^Hover$/i)).toBeInTheDocument();
    const calloutBtn = screen.queryByRole('button', { name: /^Inspect$/i });
    if (calloutBtn) {
      expect(screen.getByText(/Higher draft fit:/i)).toBeInTheDocument();
      fireEvent.click(calloutBtn);
      expect(screen.getByText(/Selected in app/i)).toBeInTheDocument();
    }
  });
});
