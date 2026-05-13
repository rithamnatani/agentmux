import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config.js';

describe('config', () => {
  it('uses verbose file logging defaults with a standard log path', () => {
    const config = loadConfig({});

    expect(config.transport).toBe('stdio');
    expect(config.httpHost).toBe('127.0.0.1');
    expect(config.httpPort).toBe(37420);
    expect(config.httpPath).toBe('/mcp');
    expect(config.logLevel).toBe('debug');
    expect(config.stderrLogLevel).toBe('error');
    expect(config.logPath).toBe(
      path.join(os.homedir(), '.agentmux', 'logs', 'agentmux.log'),
    );
    expect(config.serviceRootDir.toLowerCase()).toContain('agentmux');
    expect(config.serviceEnvPath).toContain(config.serviceRootDir);
    expect(config.serviceManifestPath).toBe(
      path.join(config.serviceRootDir, 'manifest.json'),
    );
  });

  it('allows log path and stderr level overrides from the environment', () => {
    const config = loadConfig({
      AGENTMUX_LOG_PATH: '/tmp/custom-agentmux.log',
      AGENTMUX_LOG_LEVEL: 'info',
      AGENTMUX_STDERR_LOG_LEVEL: 'silent',
    });

    expect(config.logPath).toBe('/tmp/custom-agentmux.log');
    expect(config.logLevel).toBe('info');
    expect(config.stderrLogLevel).toBe('silent');
  });

  it('parses HTTP and service configuration from the environment', () => {
    const config = loadConfig({
      AGENTMUX_TRANSPORT: 'http',
      AGENTMUX_HTTP_HOST: '127.0.0.1',
      AGENTMUX_HTTP_PORT: '40123',
      AGENTMUX_HTTP_PATH: 'custom-mcp',
      AGENTMUX_HTTP_AUTH_TOKEN: 'secret-token',
      AGENTMUX_HTTP_SESSION_IDLE_MS: '60000',
      AGENTMUX_SERVICE_ROOT_DIR: '/tmp/agentmux-service',
      AGENTMUX_SERVICE_MANIFEST_PATH: '/tmp/agentmux-service/custom-manifest.json',
    });

    expect(config.transport).toBe('http');
    expect(config.httpHost).toBe('127.0.0.1');
    expect(config.httpPort).toBe(40123);
    expect(config.httpPath).toBe('/custom-mcp');
    expect(config.httpAuthToken).toBe('secret-token');
    expect(config.httpSessionIdleMs).toBe(60000);
    expect(config.serviceRootDir).toBe('/tmp/agentmux-service');
    expect(config.serviceLogPath).toBe('/tmp/agentmux-service/logs/service.log');
    expect(config.serviceManifestPath).toBe('/tmp/agentmux-service/custom-manifest.json');
  });

  it('accepts the legacy runtime-path env var as a manifest-path alias', () => {
    const config = loadConfig({
      AGENTMUX_SERVICE_ROOT_DIR: '/tmp/agentmux-service',
      AGENTMUX_SERVICE_RUNTIME_PATH: '/tmp/agentmux-service/manifest-legacy.json',
    });

    expect(config.serviceManifestPath).toBe('/tmp/agentmux-service/manifest-legacy.json');
  });
});
