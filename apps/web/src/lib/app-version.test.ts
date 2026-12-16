import { describe, it, expect } from 'vitest';
import { compareVersions, parseVersion, updateState, type PublishedRelease } from './app-version';

/**
 * The version order decides whether a centre is told to update, so it is compared as
 * numbers, part by part. A string comparison would call 1.0.10 older than 1.0.9.
 */

const release: PublishedRelease = {
  latestVersion: '1.2.0',
  minimumVersion: '1.1.0',
  downloadUrl: '/downloads/dp-ledger-track.apk',
  notes: null,
};

describe('parseVersion', () => {
  it('reads three numeric parts', () => {
    expect(parseVersion('1.0.2')).toEqual([1, 0, 2]);
    expect(parseVersion(' 10.20.30 ')).toEqual([10, 20, 30]);
  });

  it('refuses anything that is not MAJOR.MINOR.PATCH', () => {
    for (const bad of ['1.0', '1.0.2.3', 'v1.0.2', '1.0.x', '']) {
      expect(parseVersion(bad)).toBeNull();
    }
  });
});

describe('compareVersions', () => {
  it('orders by number, not by text', () => {
    expect(compareVersions('1.0.10', '1.0.9')).toBeGreaterThan(0);
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBeGreaterThan(0);
    expect(compareVersions('1.0.2', '1.0.2')).toBe(0);
    expect(compareVersions('1.0.1', '1.0.2')).toBeLessThan(0);
  });

  it('treats an unreadable version as the oldest', () => {
    expect(compareVersions('dev', '0.0.1')).toBeLessThan(0);
    expect(compareVersions('0.0.1', 'dev')).toBeGreaterThan(0);
    expect(compareVersions('dev', 'dev')).toBe(0);
  });
});

describe('updateState', () => {
  it('is current on or above the newest build', () => {
    expect(updateState('1.2.0', release)).toBe('current');
    expect(updateState('1.3.0', release)).toBe('current');
  });

  it('offers an update between the floor and the newest build', () => {
    expect(updateState('1.1.0', release)).toBe('available');
    expect(updateState('1.1.9', release)).toBe('available');
  });

  it('requires an update below the supported floor', () => {
    expect(updateState('1.0.9', release)).toBe('required');
    expect(updateState('0.9.0', release)).toBe('required');
  });
});
