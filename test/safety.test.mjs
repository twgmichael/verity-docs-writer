// The secret check that runs before any file is sent to a provider. The secrets
// are assembled at run time so this file does not trip the repository scan.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secretReason } from '../tools/safety.mjs';

const value = 'x'.repeat(12);
const word = ['pass', 'word'].join('');
const upper = word.toUpperCase();

test('catches the common PHP forms', () => {
  for (const line of [
    `'${word}' => '${value}',`,
    `'client_secret' => "${value}",`,
    `$config['${word}'] => '${value}',`,
    `define('DB_${upper}', '${value}');`,
    `define("API_KEY", "${value}");`,
    `'key' => env('DB_${upper}', '${value}'),`,
    `$x = getenv('SMTP_PASS') ?: '${value}';`,
  ]) assert.equal(secretReason('a.php', line), 'may hold a secret', line);
});

test('leaves ordinary Laravel code alone', () => {
  for (const line of [
    `'${word}' => 'required|string|min:8|confirmed',`,
    `'${word}' => ['required', 'confirmed'],`,
    `'${word}' => 'hashed',`,
    `'${word}' => 'REDACTED',`,
    `${word} = "REDACTED"`,
    `env('DB_${upper}', 'REDACTED')`,
    `'${word}' => bcrypt($request->${word}),`,
    `'${word}' => env('DB_${upper}', ''),`,
    `'${word}s' => 'users',`,
    `env('${upper}_RESET_TABLE', '${word}_resets')`,
    `define('DB_${upper}', getenv('DB_${upper}'));`,
  ]) assert.equal(secretReason('a.php', line), null, line);
});
