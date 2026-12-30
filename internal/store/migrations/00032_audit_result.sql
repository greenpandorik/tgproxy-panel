-- +goose Up
-- A queued command is not evidence that the remote operation succeeded.
-- +goose StatementBegin
CREATE FUNCTION audit_result(event_name text, details jsonb) RETURNS text
LANGUAGE SQL IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN event_name IN ('auth.login_failed', 'branding.asset_copy_failed') THEN 'error'
    WHEN event_name = 'settings.telegram_test' THEN
      CASE details->'ok' WHEN 'true'::jsonb THEN 'success' WHEN 'false'::jsonb THEN 'error' ELSE 'unknown' END
    WHEN event_name = 'node.check' THEN
      CASE details->'all_ok' WHEN 'true'::jsonb THEN 'success' WHEN 'false'::jsonb THEN 'error' ELSE 'unknown' END
    WHEN event_name IN (
      'auth.login', 'auth.password_changed', 'auth.totp_enabled', 'auth.totp_disabled',
      'admin.create', 'admin.delete', 'alert.resolve', 'alert.resolve_bulk',
      'api_token.create', 'api_token.revoke', 'branding.activate', 'branding.create',
      'branding.delete', 'branding.update', 'branding.upload', 'key.batch_create',
      'key.bind', 'key.create', 'key.delete', 'key.import', 'key.revoke', 'key.rotate',
      'key.subscription_create', 'key.subscription_revoke', 'key.unbind', 'key.update',
      'node.create', 'node.delete', 'node.install_token', 'node.register', 'node.reorder',
      'node.update', 'settings.update', 'settings.subscription_service',
      'site_template.create', 'site_template.customize', 'site_template.delete',
      'site_template.import', 'site_template.update'
    ) THEN 'success'
    ELSE 'unknown'
  END
$$;
-- +goose StatementEnd

-- +goose Down
DROP FUNCTION audit_result(text, jsonb);
