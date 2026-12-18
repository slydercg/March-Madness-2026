// Silences the one Xcode warning every build shows: Capacitor 9.2's CapacitorBridge.swift
// declares `var registrationList` and never mutates it ("consider changing to 'let'").
// It is upstream code we can't edit in place, so this runs after every `npm install`
// (package.json "postinstall") and rewrites that single token. Idempotent, and quiet when
// the file is missing or already differs (a newer Capacitor will have its own fix).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const file = join(root, 'node_modules/@capacitor/ios/Sources/Capacitor/CapacitorBridge.swift');
if (!existsSync(file)) process.exit(0);
const src = readFileSync(file, 'utf8');
const needle = 'var registrationList = try JSONDecoder().decode(RegistrationList.self, from: pluginData)';
if (!src.includes(needle)) process.exit(0);
writeFileSync(file, src.replace(needle, needle.replace('var ', 'let ')));
console.log('patched Capacitor: registrationList is now a let (removes the Xcode warning)');
