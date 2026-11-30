// @vitest-environment node
import { afterEach, describe, test, expect, vi } from 'vitest';
import { getAppVersion, isBuildNewer, parseUpdateVersion, isUpdateNewer } from '@/utils/version';
import packageJson from '../../../package.json';

describe('parseUpdateVersion', () => {
  test('parses a stable version', () => {
    expect(parseUpdateVersion('0.11.4')).toEqual({ base: '0.11.4', stamp: null, isNightly: false });
  });
  test('parses a nightly stamp', () => {
    expect(parseUpdateVersion('0.11.4-2026061406')).toEqual({
      base: '0.11.4',
      stamp: 2026061406,
      isNightly: true,
    });
  });
  test('non-10-digit prerelease is not a nightly stamp', () => {
    expect(parseUpdateVersion('0.11.4-rc.1')).toEqual({
      base: '0.11.4',
      stamp: null,
      isNightly: false,
    });
    expect(parseUpdateVersion('0.11.4-2026')).toEqual({
      base: '0.11.4',
      stamp: null,
      isNightly: false,
    });
  });
  test('returns null for malformed input', () => {
    expect(parseUpdateVersion('')).toBeNull();
    expect(parseUpdateVersion('not-a-version')).toBeNull();
  });
});

describe('isUpdateNewer', () => {
  const cases: Array<[string, string, boolean]> = [
    ['0.11.5', '0.11.4-2026061406', true],
    ['0.11.4-2026061506', '0.11.4-2026061406', true],
    ['0.11.4-2026061406', '0.11.4-2026061506', false],
    ['0.11.4', '0.11.4-2026061406', false],
    ['0.11.4-2026061406', '0.11.4', true],
    ['0.11.5-2026070106', '0.11.4', true],
    ['0.11.4', '0.11.4', false],
    ['0.11.4-2026061406', '0.11.4-2026061406', false],
    ['0.11.4-rc.1', '0.11.4', false],
    ['', '0.11.4', false],
    ['0.11.4', '', false],
  ];
  test.each(cases)('isUpdateNewer(%s, %s) === %s', (candidate, current, expected) => {
    expect(isUpdateNewer(candidate, current)).toBe(expected);
  });
});

describe('isBuildNewer', () => {
  const cases: Array<[string, string, boolean]> = [
    ['0.12.27', '0.12.26', true],
    ['0.12.26', '0.12.26', false],
    ['0.12.25', '0.12.26', false],
    // One version, several builds: the number after "+" decides.
    ['0.12.26+57', '0.12.26+56', true],
    ['0.12.26+56', '0.12.26+56', false],
    ['0.12.26+55', '0.12.26+56', false],
    ['0.12.26+100', '0.12.26+99', true],
    ['0.12.26+1', '0.12.26', true],
    // The version still comes first.
    ['0.12.27+1', '0.12.26+56', true],
    ['0.12.25+99', '0.12.26+56', false],
    ['not a version', '0.12.26', false],
  ];
  test.each(cases)('isBuildNewer(%s, %s) === %s', (candidate, current, expected) => {
    expect(isBuildNewer(candidate, current)).toBe(expected);
  });
});

describe('getAppVersion', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('is the package version', () => {
    expect(getAppVersion()).toBe(packageJson.version);
  });

  test('carries the build number of a numbered build', () => {
    vi.stubEnv('NEXT_PUBLIC_BUILD_NUMBER', '57');
    expect(getAppVersion()).toBe(`${packageJson.version}+57`);
  });
});
