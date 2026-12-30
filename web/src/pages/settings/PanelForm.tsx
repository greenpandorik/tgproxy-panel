import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { usePutSettings, useSettings, useTelegramTest } from '@/api/settings';
import { useAuth } from '@/auth/AuthProvider';
import { DraftBanner } from '@/components/common/DraftBanner';
import { ErrorState } from '@/components/common/ErrorState';
import { Panel, PanelBody } from '@/components/common/Panel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { HelpButton } from '@/help';
import { ApiError } from '@/lib/api';
import { useDraft } from '@/lib/drafts';
import { cn } from '@/lib/utils';

import { Arriving, FormFooter } from './formShell';

import type { Settings } from '@/api/types';

const schema = z.object({
  apply_interval: z.coerce.number().int().min(10).max(3600),
  offline_after: z.coerce.number().int().min(30).max(3600),
  telegram_enabled: z.boolean(),
  chat_id: z.string(),
  telegram_language: z.enum(['ru', 'en']),
  bot_token: z.string(),
  clear_token: z.boolean(),
});

type FormValues = z.infer<typeof schema>;

const DEFAULT_VALUES: FormValues = {
  apply_interval: 30,
  offline_after: 90,
  telegram_enabled: false,
  chat_id: '',
  telegram_language: 'ru',
  bot_token: '',
  clear_token: false,
};

/** What the form remembers between visits - never the bot token. */
type PanelDraft = Omit<FormValues, 'bot_token'>;

function draftOf(v: FormValues): PanelDraft {
  return {
    apply_interval: Number(v.apply_interval),
    offline_after: Number(v.offline_after),
    telegram_enabled: v.telegram_enabled,
    chat_id: v.chat_id,
    telegram_language: v.telegram_language,
    clear_token: v.clear_token,
  };
}

function valuesFromSettings(s: Settings): FormValues {
  return {
    apply_interval: s.apply_interval,
    offline_after: s.offline_after,
    telegram_enabled: s.telegram_alerts.enabled,
    chat_id: s.telegram_alerts.chat_id,
    telegram_language: s.telegram_alerts.language === 'en' ? 'en' : 'ru',
    bot_token: '',
    clear_token: false,
  };
}

export function PanelForm() {
  const { t, i18n } = useTranslation();
  const { isOwner } = useAuth();
  const settingsQuery = useSettings();
  const putSettings = usePutSettings();
  const telegramTest = useTelegramTest();

  const {
    control,
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting, isDirty, dirtyFields },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    mode: 'onChange',
    defaultValues: DEFAULT_VALUES,
  });

  useEffect(() => {
    if (!isDirty && settingsQuery.data) reset(valuesFromSettings(settingsQuery.data));
  }, [settingsQuery.data, isDirty, reset]);

  const values = watch();
  const telegramEnabled = values.telegram_enabled;
  const clearToken = values.clear_token;
  const botTokenValue = values.bot_token;
  const chatIdValue = values.chat_id;
  const tokenSet = settingsQuery.data?.telegram_alerts.bot_token_set ?? false;

  const draft = useDraft<PanelDraft>('settings-panel', draftOf(values), {
    initial: draftOf(settingsQuery.data ? valuesFromSettings(settingsQuery.data) : DEFAULT_VALUES),
    open: isOwner && !!settingsQuery.data,
  });

  const resumeDraft = () => {
    if (!draft.draft) return;
    // The stored settings stay the baseline, so the form is dirty and Save enables.
    reset({ ...draft.draft.value, bot_token: values.bot_token }, { keepDefaultValues: true });
    draft.dismiss();
  };

  const onSubmit = async (values: FormValues) => {
    try {
      const saved = await putSettings.mutateAsync({
        apply_interval: values.apply_interval,
        offline_after: values.offline_after,
        telegram_alerts: {
          enabled: values.telegram_enabled,
          chat_id: values.chat_id.trim(),
          language: values.telegram_language,
          bot_token: values.clear_token ? '' : values.bot_token.trim() ? values.bot_token.trim() : undefined,
        },
      });
      draft.clear();
      reset(valuesFromSettings(saved));
      toast.add({ description: t('settings.panel_save_success'), type: 'success' });
    } catch (err) {
      toast.add({ description: err instanceof ApiError ? err.message : t('common.error_generic'), type: 'error' });
    }
  };

  const onTestMessage = async () => {
    try {
      const result = await telegramTest.mutateAsync({
        bot_token: botTokenValue.trim() || undefined,
        chat_id: chatIdValue.trim() || undefined,
        language: values.telegram_language,
      });
      toast.add({
        description: result.ok ? t('settings.panel_telegram_test_success') : t('common.error_generic'),
        type: result.ok ? 'success' : 'error',
      });
    } catch (err) {
      toast.add({ description: err instanceof ApiError ? err.message : t('common.error_generic'), type: 'error' });
    }
  };

  const canTestTelegram = !clearToken && (tokenSet || botTokenValue.trim().length > 0) && chatIdValue.trim().length > 0;

  if (settingsQuery.isLoading) return <Skeleton className="h-96 w-full rounded-surface" />;

  if (settingsQuery.isError) {
    return (
      <div>
        <ErrorState
          message={settingsQuery.error instanceof ApiError ? settingsQuery.error.message : t('common.error_generic')}
          retryLabel={t('common.refresh')}
          onRetry={() => void settingsQuery.refetch()}
        />
      </div>
    );
  }

  const intervals = [
    { name: 'apply_interval', id: 'panel-apply-interval', min: 10, summary: 'interval' },
    { name: 'offline_after', id: 'panel-offline-after', min: 30, summary: 'timeout' },
  ] as const;
  const seconds = new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second', unitDisplay: 'narrow' });
  const invalid = !!errors.apply_interval || !!errors.offline_after;
  const changes = intervals
    .filter(({ name }) => dirtyFields[name])
    .map(
      ({ name, summary }) =>
        `${t(`adminRefresh.settings.${summary}`)} ${settingsQuery.data?.[name]} → ${seconds.format(values[name])}`,
    );
  if (
    dirtyFields.telegram_enabled ||
    dirtyFields.chat_id ||
    dirtyFields.telegram_language ||
    dirtyFields.bot_token ||
    dirtyFields.clear_token
  ) {
    changes.push(t('adminRefresh.settings.notifications'));
  }
  const cancel = () => {
    draft.clear();
    reset();
  };

  const content = (
    <>
      <PanelBody className="space-y-4 pb-0">
        <div className="space-y-1">
          <h2 className="text-title">{t('workspace.settings_panel')}</h2>
          <p className="max-w-[72ch] text-body text-mute">{t('workspace.settings_panel_hint')}</p>
        </div>
        {draft.draft && <DraftBanner savedAt={draft.draft.savedAt} onResume={resumeDraft} onDiscard={draft.clear} />}
        <div className="divide-y divide-hairline border-y border-hairline">
          {intervals.map(({ name, id, min }) => (
            <div key={name} className="flex items-center justify-between gap-4 py-5">
              <div className="space-y-1">
                <Label htmlFor={id} className="font-semibold">
                  {t(`settings.panel_${name}`)}
                </Label>
                <p id={`${id}-hint`} className={cn('text-label', errors[name] ? 'text-destructive' : 'text-mute')}>
                  {t(`settings.panel_${name}_hint`)}
                </p>
              </div>
              {isOwner ? (
                <span className="relative w-22 shrink-0 sm:w-26">
                  <Input
                    id={id}
                    type="number"
                    min={min}
                    max={3600}
                    className="h-10 pr-7 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                    {...register(name, { valueAsNumber: true })}
                    aria-invalid={!!errors[name]}
                    aria-describedby={`${id}-hint`}
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-label text-mute"
                  >
                    {seconds.formatToParts(1).find((part) => part.type === 'unit')?.value}
                  </span>
                </span>
              ) : (
                <span id={id} className="text-body tabular-nums">
                  {seconds.format(values[name])}
                </span>
              )}
            </div>
          ))}
          <div className="space-y-4 py-5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-1">
                  {isOwner ? (
                    <Label htmlFor="panel-telegram-enabled" className="font-semibold">
                      {t('settings.panel_telegram_alerts')}
                    </Label>
                  ) : (
                    <span className="text-body font-semibold">{t('settings.panel_telegram_alerts')}</span>
                  )}
                  <HelpButton topic="settings.telegram" />
                </div>
                <p className="text-label text-mute">{t('settings.panel_telegram_hint')}</p>
              </div>
              {isOwner ? (
                <Controller
                  control={control}
                  name="telegram_enabled"
                  render={({ field }) => (
                    <Switch
                      id="panel-telegram-enabled"
                      aria-label={t('settings.panel_telegram_enabled')}
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  )}
                />
              ) : (
                <span className={cn('shrink-0 text-body', telegramEnabled ? 'text-ok' : 'text-mute')}>
                  {t(telegramEnabled ? 'adminRefresh.settings.alertsOn' : 'adminRefresh.settings.alertsOff')}
                </span>
              )}
            </div>
            {telegramEnabled && !isOwner && (
              <dl className="grid gap-3 text-body sm:grid-cols-2 [&_dt]:text-label [&_dt]:text-mute">
                <div>
                  <dt>{t('settings.panel_telegram_chat_id')}</dt>
                  <dd className="wrap-anywhere">{chatIdValue || '—'}</dd>
                </div>
                <div>
                  <dt>{t('settings.panel_telegram_language')}</dt>
                  <dd>{t(`settings.panel_telegram_language_${values.telegram_language}`)}</dd>
                </div>
              </dl>
            )}
            {telegramEnabled && isOwner && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="panel-chat-id">{t('settings.panel_telegram_chat_id')}</Label>
                  <Input id="panel-chat-id" className="mono text-mono max-w-48" {...register('chat_id')} />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="panel-telegram-language">{t('settings.panel_telegram_language')}</Label>
                  <select
                    id="panel-telegram-language"
                    className="ops-select max-w-48"
                    aria-describedby="panel-telegram-language-hint"
                    {...register('telegram_language')}
                  >
                    <option value="ru">{t('settings.panel_telegram_language_ru')}</option>
                    <option value="en">{t('settings.panel_telegram_language_en')}</option>
                  </select>
                  <p id="panel-telegram-language-hint" className="text-label text-mute">
                    {t('settings.panel_telegram_language_hint')}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="panel-bot-token">{t('settings.panel_telegram_bot_token')}</Label>
                    <span className="flex items-center gap-1.5 text-label text-mute">
                      <span
                        className={cn('size-[7px] shrink-0 rounded-pill', tokenSet ? 'bg-ok' : 'bg-pending')}
                        aria-hidden="true"
                      />
                      {tokenSet ? t('settings.panel_telegram_token_set') : t('settings.panel_telegram_token_not_set')}
                    </span>
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Input
                      id="panel-bot-token"
                      type="password"
                      autoComplete="off"
                      className="mono text-mono"
                      placeholder={tokenSet ? t('settings.panel_telegram_bot_token_placeholder') : undefined}
                      disabled={clearToken}
                      {...register('bot_token')}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      className="self-start sm:shrink-0 sm:self-auto"
                      disabled={!canTestTelegram || telegramTest.isPending}
                      onClick={() => void onTestMessage()}
                    >
                      {telegramTest.isPending
                        ? t('settings.panel_telegram_test_sending')
                        : t('settings.panel_telegram_test_button')}
                    </Button>
                  </div>
                  {tokenSet && (
                    <label className="flex items-center gap-2 pt-1 text-label text-mute">
                      <Controller
                        control={control}
                        name="clear_token"
                        render={({ field }) => <Checkbox checked={field.value} onCheckedChange={(v) => field.onChange(!!v)} />}
                      />
                      {t('settings.panel_telegram_clear_token')}
                    </label>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </PanelBody>
      <FormFooter
        className="rounded-t-none border-0 px-(--panel-x) py-5"
        note={!isOwner ? t('settings.panel_owner_only_note') : undefined}
        dirty={isOwner && isDirty}
        changes={
          invalid ? <span className="text-err">{t('adminRefresh.settings.invalid')}</span> : changes.join(' · ') || undefined
        }
        pending={isSubmitting}
        onCancel={cancel}
      >
        {isOwner && (
          <Button type="submit" disabled={isSubmitting || !isDirty || invalid}>
            {t('common.save')}
          </Button>
        )}
      </FormFooter>
    </>
  );
  return (
    <Arriving>
      <Panel className="overflow-visible">
        {isOwner ? (
          <form
            className="min-w-0"
            onSubmit={(e) => {
              e.preventDefault();
              if (isDirty && !isSubmitting) void handleSubmit(onSubmit)(e);
            }}
            noValidate
          >
            {content}
          </form>
        ) : (
          content
        )}
      </Panel>
    </Arriving>
  );
}
