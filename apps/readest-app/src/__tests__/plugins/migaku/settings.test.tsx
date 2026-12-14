// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import MigakuForm from '@/components/settings/integrations/MigakuForm';
import { useSettingsStore } from '@/store/settingsStore';
import { DEFAULT_MIGAKU_SETTINGS } from '@/plugins/migaku/client';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
const original = useSettingsStore.getState();
afterEach(() => {
  cleanup();
  useSettingsStore.setState(original);
});

it('saves mark controls immediately without changing the gateway or the saved reader key', () => {
  const migaku = {
    ...DEFAULT_MIGAKU_SETTINGS,
    url: 'https://example.test',
    token: 'test-key',
    enabled: true,
  };
  const saveSettings = vi.fn().mockResolvedValue(undefined);
  useSettingsStore.setState({ settings: { migaku } as SystemSettings, saveSettings });
  render(<MigakuForm onBack={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Tracking paw'), { target: { value: 'compact' } });
  fireEvent.change(screen.getByLabelText('Underline weight'), { target: { value: 'thin' } });
  for (const label of [
    'Tap marked words',
    'Word shortcuts',
    'Learning checkmarks',
    'Tracked words only',
    'Mark unknown words',
    'Analyze ahead',
    'Highlight Instead of Underline',
  ]) {
    fireEvent.click(screen.getByText(label).closest('label')!.querySelector('input')!);
  }
  expect(screen.queryByLabelText('Underline weight')).toBeNull();
  expect(saveSettings).toHaveBeenLastCalledWith(
    {},
    expect.objectContaining({
      migaku: {
        ...migaku,
        pawSize: 'compact',
        lineWeight: 'thin',
        trackedOnly: true,
        tapLookup: true,
        wordShortcuts: true,
        learningCheck: false,
        showUnknown: false,
        preload: false,
        markStyle: 'highlight',
      },
    }),
  );
});
