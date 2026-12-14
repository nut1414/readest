import clsx from 'clsx';
import React, { useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import type { MigakuSettings } from '@/types/settings';
import {
  DEFAULT_MIGAKU_SETTINGS,
  MIGAKU_GATEWAY,
  keyManagementUrl,
  testConnection,
} from '@/plugins/migaku/client';
import SubPageHeader from '../SubPageHeader';
import {
  BoxedList,
  SectionTitle,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
} from '../primitives';
import SelfSignedCertSwitch from './SelfSignedCertSwitch';

interface MigakuFormProps {
  onBack: () => void;
}

const inputClass = 'input eink-bordered h-11 w-full text-sm focus:outline-hidden';

/**
 * Migaku word progress through a self-hosted Migaku proxy
 * (https://github.com/nut1414/migaku-proxy): word marks on the page and status
 * buttons in the dictionary popup.
 */
const MigakuForm: React.FC<MigakuFormProps> = ({ onBack }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const migaku: MigakuSettings = { ...DEFAULT_MIGAKU_SETTINGS, ...settings.migaku };
  const [url, setUrl] = useState(migaku.url || MIGAKU_GATEWAY);
  const keysUrl = keyManagementUrl(url);
  const [token, setToken] = useState(migaku.token);
  const [language, setLanguage] = useState(migaku.language);
  const [testing, setTesting] = useState(false);

  const save = async (patch: Partial<MigakuSettings>) => {
    const live = useSettingsStore.getState().settings;
    const next = { ...live, migaku: { ...DEFAULT_MIGAKU_SETTINGS, ...live.migaku, ...patch } };
    setSettings(next);
    await saveSettings(envConfig, next);
  };

  const connection = () => {
    const cleanUrl = url.trim().replace(/\/+$/u, '');
    const cleanToken = token.trim();
    const cleanLanguage = language.trim().toLowerCase();
    if (!keysUrl || !cleanToken || /\s/u.test(cleanToken) || !/^[a-z]{2,3}$/u.test(cleanLanguage)) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Enter a proxy URL, API key, and two- or three-letter language code.'),
      });
      return null;
    }
    return { url: cleanUrl, token: cleanToken, language: cleanLanguage };
  };

  const handleSave = async () => {
    const values = connection();
    if (!values) return;
    await save({ ...values, enabled: true });
    eventDispatcher.dispatch('toast', { type: 'info', message: _('Migaku settings saved') });
  };

  const handleTest = async () => {
    const values = connection();
    if (!values) return;
    setTesting(true);
    try {
      await testConnection({ ...migaku, ...values });
      eventDispatcher.dispatch('toast', { type: 'info', message: _('Connected to Migaku proxy') });
    } catch (error) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className='w-full'>
      <SubPageHeader
        parentLabel={_('Integrations')}
        currentLabel={_('Migaku')}
        description={_(
          'Show Migaku word status on the page and change it from the dictionary popup, through your Migaku proxy.',
        )}
        onBack={onBack}
      />
      <div className='space-y-5'>
        <BoxedList>
          <SettingsSwitchRow
            label={_('Enable Migaku')}
            checked={migaku.enabled}
            onChange={() => save({ enabled: !migaku.enabled })}
          />
          <SettingsSwitchRow
            label={_('Show Page Marks')}
            checked={migaku.showMarks}
            onChange={() => save({ showMarks: !migaku.showMarks })}
          />
          <SettingsSwitchRow
            label={_('Word shortcuts')}
            description={_(
              'In the dictionary, press K for Known, L for Learning, U for Unknown, I for Ignored or T to toggle tracking.',
            )}
            checked={!!migaku.wordShortcuts}
            onChange={() => save({ wordShortcuts: !migaku.wordShortcuts })}
          />
        </BoxedList>
        {migaku.showMarks && (
          <div className='space-y-1.5'>
            <SectionTitle>{_('Page marks')}</SectionTitle>
            <BoxedList>
              <SettingsSwitchRow
                label={_('Tracked words only')}
                checked={!!migaku.trackedOnly}
                onChange={() => save({ trackedOnly: !migaku.trackedOnly })}
              />
              <SettingsSwitchRow
                label={_('Mark unknown words')}
                checked={migaku.showUnknown !== false}
                onChange={() => save({ showUnknown: migaku.showUnknown === false })}
              />
              <SettingsSwitchRow
                label={_('Mark learning words')}
                checked={migaku.showLearning !== false}
                onChange={() => save({ showLearning: migaku.showLearning === false })}
              />
              {migaku.showLearning !== false && (
                <SettingsSwitchRow
                  label={_('Learning checkmarks')}
                  checked={migaku.learningCheck !== false}
                  onChange={() => save({ learningCheck: migaku.learningCheck === false })}
                />
              )}
              <SettingsRow label={_('Tracking paw')}>
                <SettingsSelect
                  ariaLabel={_('Tracking paw')}
                  value={migaku.pawSize ?? 'normal'}
                  options={[
                    { value: 'off', label: _('Off') },
                    { value: 'compact', label: _('Small') },
                    { value: 'normal', label: _('Default') },
                    { value: 'large', label: _('Large') },
                  ]}
                  onChange={(e) => save({ pawSize: e.target.value as MigakuSettings['pawSize'] })}
                />
              </SettingsRow>
              <SettingsSwitchRow
                label={_('Highlight Instead of Underline')}
                checked={migaku.markStyle === 'highlight'}
                onChange={() =>
                  save({ markStyle: migaku.markStyle === 'highlight' ? 'underline' : 'highlight' })
                }
              />
              {migaku.markStyle !== 'highlight' && (
                <SettingsRow label={_('Underline weight')}>
                  <SettingsSelect
                    ariaLabel={_('Underline weight')}
                    value={migaku.lineWeight ?? 'normal'}
                    options={[
                      { value: 'thin', label: _('Thin') },
                      { value: 'normal', label: _('Default') },
                      { value: 'bold', label: _('Bold') },
                    ]}
                    onChange={(e) =>
                      save({ lineWeight: e.target.value as MigakuSettings['lineWeight'] })
                    }
                  />
                </SettingsRow>
              )}
              <SettingsSwitchRow
                label={_('Tap marked words')}
                description={_(
                  'Tap a marked word to open its dictionary entry. Tap unmarked text or the margin to turn pages.',
                )}
                checked={!!migaku.tapLookup}
                onChange={() => save({ tapLookup: !migaku.tapLookup })}
              />
              <SettingsSwitchRow
                label={_('Analyze ahead')}
                description={_('Include upcoming paragraphs for faster page turns.')}
                checked={migaku.preload !== false}
                onChange={() => save({ preload: migaku.preload === false })}
              />
            </BoxedList>
          </div>
        )}

        <form
          className='space-y-4'
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave();
          }}
        >
          <div className='space-y-1.5'>
            <SectionTitle as='label' htmlFor='migaku-url' className='block'>
              {_('Proxy URL')}
            </SectionTitle>
            <input
              id='migaku-url'
              type='url'
              dir='ltr'
              placeholder={MIGAKU_GATEWAY}
              className={`${inputClass} rtl:text-right`}
              spellCheck='false'
              autoCapitalize='off'
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <div className='space-y-1.5'>
            <SectionTitle as='label' htmlFor='migaku-token' className='block'>
              {_('API key')}
            </SectionTitle>
            <input
              id='migaku-token'
              type='password'
              dir='ltr'
              className={`${inputClass} rtl:text-right`}
              autoComplete='off'
              spellCheck='false'
              autoCapitalize='off'
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            {keysUrl && (
              <a
                href={keysUrl}
                target='_blank'
                rel='noopener noreferrer'
                className='link link-primary inline-block py-1 text-sm'
              >
                {_('Manage API keys')}
              </a>
            )}
          </div>
          <div className='space-y-1.5'>
            <SectionTitle as='label' htmlFor='migaku-language' className='block'>
              {_('Language Code')}
            </SectionTitle>
            <input
              id='migaku-language'
              type='text'
              placeholder='ja'
              className={inputClass}
              spellCheck='false'
              autoCapitalize='off'
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
            />
          </div>
          <div className='flex justify-end gap-2'>
            <button
              type='button'
              disabled={testing}
              onClick={handleTest}
              className={clsx('btn btn-ghost eink-bordered h-10 min-h-10 rounded-lg px-4 text-sm')}
            >
              {testing ? _('Testing…') : _('Test Connection')}
            </button>
            <button
              type='submit'
              className='btn btn-contrast h-10 min-h-10 rounded-lg px-5 text-sm font-medium'
            >
              {_('Save')}
            </button>
          </div>
        </form>

        <SelfSignedCertSwitch
          checked={migaku.allowSelfSignedCert === true}
          onChange={() => save({ allowSelfSignedCert: migaku.allowSelfSignedCert !== true })}
        />
      </div>
    </div>
  );
};

export default MigakuForm;
