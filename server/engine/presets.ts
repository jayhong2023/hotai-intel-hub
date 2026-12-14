import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  getDb,
  listCustomPresetTemplates,
  listEventsWithArticles,
  saveCustomPresetTemplate,
  setAppSetting,
  withTransaction,
} from '../db.ts';
import type {
  ConnectorType,
  Organization,
  OrgRoleType,
  PresetLensSpec,
  PresetPushPlaceholder,
  PresetRoleSpec,
  PresetSourceSpec,
  PresetTemplate,
  PushDeliveryMode,
  PushPlatform,
  Tenant,
  TenantType,
} from '../types.ts';
import { generatePerspectivesForEvent } from './pipeline.ts';
import { canonicalizeUrl } from './dedupe.ts';

const PRESETS_DIR = path.join(process.cwd(), 'presets');

const PRESET_ID_ALIASES: Record<string, string> = {
  'personal-ai': 'personal_ai_radar_v1',
  'enterprise-ctf-jewelry': 'enterprise_retail_jewelry_ctf_v1',
};

function replaceEntityUrl(url: string, fromEntity: string, toEntity: string): string {
  if (!fromEntity || !toEntity || fromEntity === toEntity) return url;
  const encodedFrom = encodeURIComponent(fromEntity);
  const encodedTo = encodeURIComponent(toEntity);
  return url.split(fromEntity).join(toEntity).split(encodedFrom).join(encodedTo);
}

function replaceEntityText(text: string, fromEntity: string, toEntity: string): string {
  if (!fromEntity || !toEntity || fromEntity === toEntity) return text;
  return text.split(fromEntity).join(toEntity);
}

function replaceEntityList(list: string[], fromEntity: string, toEntity: string, ensureIncluded = true): string[] {
  if (!fromEntity || !toEntity || fromEntity === toEntity) return list;
  const replaced = list.map((item) => replaceEntityText(item, fromEntity, toEntity));
  if (ensureIncluded && !replaced.includes(toEntity)) {
    replaced.unshift(toEntity);
  }
  return Array.from(new Set(replaced));
}

const VALID_TENANT_TYPES = new Set<TenantType>(['personal', 'org', 'conglomerate']);
const VALID_DEPLOY_MODES = new Set(['saas', 'private']);
const VALID_ROLE_TYPES = new Set<OrgRoleType>(['personal', 'hq', 'division', 'department']);
const VALID_CONNECTOR_TYPES = new Set<ConnectorType>(['rss', 'web', 'api', 'social_bridge', 'internal']);
const VALID_PUSH_PLATFORMS = new Set<PushPlatform>(['feishu', 'wecom', 'webhook']);
const VALID_TOPICS = new Set(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']);
const VALID_LANGUAGES = new Set(['zh', 'en', 'multi']);
const SOURCE_ID_RE = /^src-[a-z0-9-]{2,60}$/;

function isNonEmptyString(v: unknown, minLen = 1, maxLen = 2000): v is string {
  return typeof v === 'string' && v.trim().length >= minLen && v.trim().length <= maxLen;
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

function validateSourceSpec(raw: unknown, prefix: string, errors: string[]): PresetSourceSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${prefix} 必须是对象`);
    return null;
  }
  const s = raw as Record<string, unknown>;
  if (!isNonEmptyString(s.name, 2, 140)) errors.push(`${prefix}.name 必须是 2-140 字符的非空字符串`);
  if (!isNonEmptyString(s.url, 5, 500)) errors.push(`${prefix}.url 必须是有效地址字符串`);
  if (!VALID_CONNECTOR_TYPES.has(s.connectorType as ConnectorType)) {
    errors.push(`${prefix}.connectorType 必须是 rss/web/api/social_bridge/internal`);
  }
  if (!isNonEmptyString(s.category, 1, 60)) errors.push(`${prefix}.category 必须是非空字符串`);
  if (s.tier !== 1 && s.tier !== 2 && s.tier !== 3) errors.push(`${prefix}.tier 必须是 1、2 或 3`);
  if (s.scope !== undefined && !['global', 'tenant', 'org'].includes(String(s.scope))) {
    errors.push(`${prefix}.scope 必须是 global/tenant/org`);
  }
  if (s.id !== undefined && (typeof s.id !== 'string' || !SOURCE_ID_RE.test(s.id.trim()))) {
    errors.push(`${prefix}.id 必须匹配 src-[a-z0-9-]{2,60}`);
  }
  if (s.tags !== undefined) {
    if (!isStringArray(s.tags) || s.tags.length > 12 || s.tags.some((t) => t.trim().length === 0 || t.trim().length > 40)) {
      errors.push(`${prefix}.tags 必须是最多 12 个、每个 1-40 字符的字符串数组`);
    }
  }
  if (s.topic !== undefined && !VALID_TOPICS.has(String(s.topic))) {
    errors.push(`${prefix}.topic 必须是 T1-T7 之一`);
  }
  if (s.language !== undefined && !VALID_LANGUAGES.has(String(s.language))) {
    errors.push(`${prefix}.language 必须是 zh/en/multi 之一`);
  }
  if (s.reviewRequired !== undefined && typeof s.reviewRequired !== 'boolean') {
    errors.push(`${prefix}.reviewRequired 必须是布尔值`);
  }

  return {
    id: typeof s.id === 'string' ? s.id.trim() : undefined,
    name: String(s.name || '').trim(),
    url: String(s.url || '').trim(),
    connectorType: s.connectorType as ConnectorType,
    category: String(s.category || '').trim(),
    tier: Number(s.tier) as 1 | 2 | 3,
    scope: (s.scope as 'global' | 'tenant' | 'org' | undefined) || undefined,
    enabled: s.enabled === undefined ? true : Boolean(s.enabled),
    notes: typeof s.notes === 'string' ? s.notes.trim() : '',
    tags: isStringArray(s.tags) ? s.tags.map((t) => t.trim()).filter(Boolean) : undefined,
    topic: s.topic !== undefined ? String(s.topic) : undefined,
    language: s.language !== undefined ? (String(s.language) as 'zh' | 'en' | 'multi') : undefined,
    reviewRequired: s.reviewRequired === undefined ? undefined : Boolean(s.reviewRequired),
  };
}

function validateLensSpec(raw: unknown, prefix: string, errors: string[]): PresetLensSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${prefix} 必须是对象`);
    return null;
  }
  const l = raw as Record<string, unknown>;
  if (!isNonEmptyString(l.name, 2, 120)) errors.push(`${prefix}.name 必填`);
  if (typeof l.description !== 'string') errors.push(`${prefix}.description 必须是字符串`);
  if (!isStringArray(l.keywords)) errors.push(`${prefix}.keywords 必须是字符串数组`);
  if (!isStringArray(l.entities)) errors.push(`${prefix}.entities 必须是字符串数组`);
  if (!isStringArray(l.redlineKeywords)) errors.push(`${prefix}.redlineKeywords 必须是字符串数组`);
  for (const field of ['tier1Threshold', 'tier2Threshold', 'tier3Threshold'] as const) {
    const val = Number(l[field]);
    if (!Number.isFinite(val) || val < 0 || val > 100) {
      errors.push(`${prefix}.${field} 必须是 0-100 的数字`);
    }
  }
  if (!isNonEmptyString(l.promptStandard, 4, 1200)) errors.push(`${prefix}.promptStandard 必须为 4-1200 字`);
  if (!isNonEmptyString(l.perspectivePrompt, 4, 1200)) errors.push(`${prefix}.perspectivePrompt 必须为 4-1200 字`);
  for (const field of ['alphaGlobalHeat', 'betaRelevance'] as const) {
    const val = Number(l[field]);
    if (!Number.isFinite(val) || val < 0 || val > 1) {
      errors.push(`${prefix}.${field} 必须是 0-1 的数字`);
    }
  }

  return {
    name: String(l.name || '').trim(),
    description: String(l.description || '').trim(),
    keywords: isStringArray(l.keywords) ? l.keywords.map((x) => x.trim()).filter(Boolean) : [],
    entities: isStringArray(l.entities) ? l.entities.map((x) => x.trim()).filter(Boolean) : [],
    redlineKeywords: isStringArray(l.redlineKeywords) ? l.redlineKeywords.map((x) => x.trim()).filter(Boolean) : [],
    tier1Threshold: Number(l.tier1Threshold),
    tier2Threshold: Number(l.tier2Threshold),
    tier3Threshold: Number(l.tier3Threshold),
    promptStandard: String(l.promptStandard || '').trim(),
    perspectivePrompt: String(l.perspectivePrompt || '').trim(),
    alphaGlobalHeat: Number(l.alphaGlobalHeat),
    betaRelevance: Number(l.betaRelevance),
  };
}

export function validatePresetTemplate(
  raw: unknown
): { ok: true; preset: PresetTemplate } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['模板根节点必须是 JSON 对象'] };
  }
  const obj = raw as Record<string, unknown>;

  if (!isNonEmptyString(obj.id, 2, 64) || !/^[a-z0-9][a-z0-9-_]{1,63}$/.test(obj.id.trim())) {
    errors.push('id 必须为小写字母/数字/连字符组成的 slug（2-64位）');
  }
  if (!isNonEmptyString(obj.name, 2, 120)) errors.push('name 必须为 2-120 字符');
  if (!isNonEmptyString(obj.version, 5, 24) || !/^\d+\.\d+\.\d+$/.test(obj.version.trim())) {
    errors.push('version 必须符合语义化版本格式（如 1.0.0）');
  }
  if (!isNonEmptyString(obj.industry, 2, 80)) errors.push('industry 必填');
  if (typeof obj.description !== 'string') errors.push('description 必须是字符串');

  // Tenant block
  const tenantRaw = obj.tenant as Record<string, unknown> | undefined;
  if (!tenantRaw || typeof tenantRaw !== 'object' || Array.isArray(tenantRaw)) {
    errors.push('tenant 必须是对象');
  } else {
    if (!isNonEmptyString(tenantRaw.defaultName, 2, 120)) errors.push('tenant.defaultName 必填');
    if (
      !isNonEmptyString(tenantRaw.defaultSlug, 2, 48) ||
      !/^[a-z0-9][a-z0-9-]{1,48}$/.test(tenantRaw.defaultSlug.trim())
    ) {
      errors.push('tenant.defaultSlug 必须是小写字母/数字/连字符 slug');
    }
    if (!VALID_TENANT_TYPES.has(tenantRaw.type as TenantType)) {
      errors.push('tenant.type 必须是 personal/org/conglomerate');
    }
    if (!VALID_DEPLOY_MODES.has(String(tenantRaw.deployMode))) {
      errors.push('tenant.deployMode 必须是 saas 或 private');
    }
  }

  // Shared sources
  const sharedSources: PresetSourceSpec[] = [];
  if (!Array.isArray(obj.sharedSources)) {
    errors.push('sharedSources 必须是数组');
  } else {
    obj.sharedSources.forEach((s, idx) => {
      const parsed = validateSourceSpec(s, `sharedSources[${idx}]`, errors);
      if (parsed) sharedSources.push(parsed);
    });
  }

  // Roles
  const roles: PresetRoleSpec[] = [];
  const roleKeys = new Set<string>();
  if (!Array.isArray(obj.roles) || obj.roles.length === 0) {
    errors.push('roles 必须是包含至少 1 个角色的数组');
  } else {
    obj.roles.forEach((rRaw, idx) => {
      const prefix = `roles[${idx}]`;
      if (!rRaw || typeof rRaw !== 'object' || Array.isArray(rRaw)) {
        errors.push(`${prefix} 必须是对象`);
        return;
      }
      const r = rRaw as Record<string, unknown>;
      const key = typeof r.key === 'string' ? r.key.trim() : '';
      if (!/^[a-z0-9][a-z0-9-_]{1,48}$/.test(key)) {
        errors.push(`${prefix}.key 必须为合法角色 slug`);
      } else if (roleKeys.has(key)) {
        errors.push(`${prefix}.key "${key}" 重复`);
      } else {
        roleKeys.add(key);
      }

      if (!isNonEmptyString(r.name, 2, 120)) errors.push(`${prefix}.name 必填`);
      if (!isNonEmptyString(r.code, 2, 32)) errors.push(`${prefix}.code 必填`);
      if (!VALID_ROLE_TYPES.has(r.roleType as OrgRoleType)) {
        errors.push(`${prefix}.roleType 必须是 personal/hq/division/department`);
      }
      if (r.parentRoleKey !== null && typeof r.parentRoleKey !== 'string') {
        errors.push(`${prefix}.parentRoleKey 必须是 null 或父角色 key 字符串`);
      }
      if (typeof r.inheritParentPolicies !== 'boolean') {
        errors.push(`${prefix}.inheritParentPolicies 必须是布尔值`);
      }

      const lens = validateLensSpec(r.lens, `${prefix}.lens`, errors);
      const roleSources: PresetSourceSpec[] = [];
      if (!Array.isArray(r.sources)) {
        errors.push(`${prefix}.sources 必须是数组`);
      } else {
        r.sources.forEach((s, sIdx) => {
          const parsed = validateSourceSpec(s, `${prefix}.sources[${sIdx}]`, errors);
          if (parsed) roleSources.push(parsed);
        });
      }

      const pushPlaceholders: PresetPushPlaceholder[] = [];
      if (!Array.isArray(r.pushPlaceholders)) {
        errors.push(`${prefix}.pushPlaceholders 必须是数组`);
      } else {
        r.pushPlaceholders.forEach((pRaw, pIdx) => {
          const pPrefix = `${prefix}.pushPlaceholders[${pIdx}]`;
          if (!pRaw || typeof pRaw !== 'object' || Array.isArray(pRaw)) {
            errors.push(`${pPrefix} 必须是对象`);
            return;
          }
          const p = pRaw as Record<string, unknown>;
          if (!VALID_PUSH_PLATFORMS.has(p.platform as PushPlatform)) {
            errors.push(`${pPrefix}.platform 必须是 feishu/wecom/webhook`);
          }
          if (!isNonEmptyString(p.name, 2, 120)) errors.push(`${pPrefix}.name 必填`);
          if (typeof p.webhookUrl !== 'string') errors.push(`${pPrefix}.webhookUrl 必须是字符串`);
          pushPlaceholders.push({
            platform: p.platform as PushPlatform,
            name: String(p.name || '').trim(),
            webhookUrl: String(p.webhookUrl || '').trim(),
            enabled: p.enabled === undefined ? true : Boolean(p.enabled),
            pushDaily: p.pushDaily === undefined ? true : Boolean(p.pushDaily),
            pushRedline: p.pushRedline === undefined ? true : Boolean(p.pushRedline),
          });
        });
      }

      if (lens) {
        roles.push({
          key,
          name: String(r.name || '').trim(),
          code: String(r.code || '').trim(),
          roleType: r.roleType as OrgRoleType,
          parentRoleKey: r.parentRoleKey ? String(r.parentRoleKey).trim() : null,
          inheritParentPolicies: Boolean(r.inheritParentPolicies),
          description: typeof r.description === 'string' ? r.description.trim() : '',
          required: Boolean(r.required),
          defaultSelected: r.defaultSelected === undefined ? true : Boolean(r.defaultSelected),
          lens,
          sources: roleSources,
          pushPlaceholders,
        });
      }
    });

    // Validate parentRoleKey references
    for (const role of roles) {
      if (role.parentRoleKey && !roleKeys.has(role.parentRoleKey)) {
        errors.push(`角色 "${role.key}" 的 parentRoleKey "${role.parentRoleKey}" 不存在于 roles 中`);
      }
      if (role.parentRoleKey === role.key) {
        errors.push(`角色 "${role.key}" 不能将自身设为 parentRoleKey`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const tenantObj = obj.tenant as Record<string, unknown>;
  return {
    ok: true,
    preset: {
      id: String(obj.id).trim(),
      name: String(obj.name).trim(),
      version: String(obj.version).trim(),
      industry: String(obj.industry).trim(),
      description: String(obj.description || '').trim(),
      tenant: {
        defaultName: String(tenantObj.defaultName).trim(),
        defaultSlug: String(tenantObj.defaultSlug).trim(),
        primaryEntity: typeof tenantObj.primaryEntity === 'string' ? tenantObj.primaryEntity.trim() : undefined,
        type: tenantObj.type as TenantType,
        deployMode: tenantObj.deployMode as 'saas' | 'private',
        description: String(tenantObj.description || '').trim(),
      },
      sharedSources,
      roles,
    },
  };
}

export function getPresetSchema(): Record<string, unknown> {
  const schemaPath = path.join(PRESETS_DIR, 'schema.json');
  if (!fs.existsSync(schemaPath)) {
    return { error: 'schema.json not found' };
  }
  return JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as Record<string, unknown>;
}

export function listBuiltInPresets(): PresetTemplate[] {
  if (!fs.existsSync(PRESETS_DIR)) return [];
  const files = fs
    .readdirSync(PRESETS_DIR)
    .filter((f) => f.endsWith('.json') && f !== 'schema.json')
    .sort();

  const presets: PresetTemplate[] = [];
  for (const file of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(PRESETS_DIR, file), 'utf8')) as unknown;
      const validated = validatePresetTemplate(raw);
      if (validated.ok) {
        presets.push({ ...validated.preset, builtIn: true });
      } else {
        console.warn(`[Presets] Invalid built-in preset ${file}:`, validated.errors);
      }
    } catch (err) {
      console.warn(`[Presets] Failed to load ${file}:`, err);
    }
  }
  return presets;
}

export function listAllPresets(): PresetTemplate[] {
  const map = new Map<string, PresetTemplate>();
  for (const p of listBuiltInPresets()) {
    map.set(p.id, p);
  }
  for (const custom of listCustomPresetTemplates()) {
    map.set(custom.id, { ...custom, builtIn: false });
  }
  return Array.from(map.values());
}

export function importPresetTemplate(
  raw: unknown
): { ok: true; preset: PresetTemplate } | { ok: false; errors: string[] } {
  const validated = validatePresetTemplate(raw);
  if (!validated.ok) return validated;

  // Protect built-in presets and their aliases from being overwritten
  const builtInIds = new Set(listBuiltInPresets().map((p) => p.id));
  const aliasIds = new Set(Object.keys(PRESET_ID_ALIASES));
  if (builtInIds.has(validated.preset.id) || aliasIds.has(validated.preset.id)) {
    return {
      ok: false,
      errors: [`不允许覆盖内置模板 ID "${validated.preset.id}"，请使用新的自定义模板 id`],
    };
  }

  saveCustomPresetTemplate(validated.preset);
  return { ok: true, preset: { ...validated.preset, builtIn: false } };
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return cleaned || `tenant-${crypto.randomUUID().slice(0, 6)}`;
}

export async function applyPresetTemplate(input: {
  presetId: string;
  tenantName?: string;
  tenantSlug?: string;
  deployMode?: 'saas' | 'private';
  selectedRoleKeys?: string[];
  entityReplacement?: string;
  rolePushEnabled?: Record<string, boolean>;
  pushDeliveryMode?: PushDeliveryMode;
  demoWebhookUrl?: string;
  demoSecret?: string;
  roleWebhooks?: Record<string, { webhookUrl?: string; secret?: string }>;
}): Promise<
  | {
      ok: true;
      presetId: string;
      tenant: Tenant;
      organizations: Organization[];
      lensesCreated: number;
      sourcesCreated: number;
      pushChannelsCreated: number;
      rootOrgId: string;
      entityApplied: string | null;
      pushDeliveryMode: PushDeliveryMode;
      reusedFactEventsCount: number;
      perspectivesGenerated: number;
    }
  | { ok: false; error: string }
> {
  const all = listAllPresets();
  const resolvedPresetId = PRESET_ID_ALIASES[input.presetId] || input.presetId;
  const preset = all.find((p) => p.id === resolvedPresetId || p.id === input.presetId);
  if (!preset) {
    return { ok: false, error: `未找到模板：${input.presetId}` };
  }

  const fromEntity = preset.tenant.primaryEntity?.trim() || '';
  const toEntity = input.entityReplacement?.trim() || fromEntity;
  const shouldReplaceEntity = Boolean(fromEntity && toEntity && fromEntity !== toEntity);

  // Always include all required roles automatically + selected optional roles
  const selectedSet = new Set(
    input.selectedRoleKeys && input.selectedRoleKeys.length > 0
      ? input.selectedRoleKeys
      : preset.roles.filter((r) => r.required || r.defaultSelected !== false).map((r) => r.key)
  );
  for (const r of preset.roles) {
    if (r.required) {
      selectedSet.add(r.key);
    }
  }
  const chosenRoles = preset.roles.filter((r) => selectedSet.has(r.key));
  const effectiveRoles = chosenRoles.length > 0 ? chosenRoles : [preset.roles[0]];

  // Sort roles so parent roles are created before children
  const orderedRoles: PresetRoleSpec[] = [];
  const remaining = [...effectiveRoles];
  const placed = new Set<string>();
  while (remaining.length > 0) {
    let progressed = false;
    for (let i = 0; i < remaining.length; i++) {
      const r = remaining[i];
      const parentInSelection = r.parentRoleKey && effectiveRoles.some((x) => x.key === r.parentRoleKey);
      if (!parentInSelection || placed.has(r.parentRoleKey!)) {
        orderedRoles.push(r);
        placed.add(r.key);
        remaining.splice(i, 1);
        progressed = true;
        break;
      }
    }
    if (!progressed) {
      orderedRoles.push(remaining.shift()!);
    }
  }

  const slugBase = sanitizeSlug(input.tenantSlug?.trim() || preset.tenant.defaultSlug);
  const rawDefaultTenantName = shouldReplaceEntity
    ? replaceEntityText(preset.tenant.defaultName, fromEntity, toEntity)
    : preset.tenant.defaultName;
  const tenantName = input.tenantName?.trim() || rawDefaultTenantName;
  const tenantDescription = shouldReplaceEntity
    ? replaceEntityText(preset.tenant.description, fromEntity, toEntity)
    : preset.tenant.description;
  const deployMode = input.deployMode || preset.tenant.deployMode;
  const pushDeliveryMode: PushDeliveryMode =
    input.pushDeliveryMode === 'demo_single_group' ? 'demo_single_group' : 'prod_multi_group';
  const now = new Date().toISOString();

  const txResult = withTransaction((db) => {
    let tenantId = `tenant-${slugBase}`;
    const existingTenant = db.prepare('SELECT id FROM tenants WHERE id = ?').get(tenantId);
    if (existingTenant) {
      tenantId = `tenant-${slugBase}-${crypto.randomUUID().slice(0, 6)}`;
    }

    db.prepare(
      'INSERT INTO tenants (id, name, type, description, deploy_mode, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(tenantId, tenantName, preset.tenant.type, tenantDescription, deployMode, now);

    const roleKeyToOrgId = new Map<string, string>();
    const createdOrgs: Organization[] = [];
    let lensesCreated = 0;
    let sourcesCreated = 0;
    let pushChannelsCreated = 0;

    for (const role of orderedRoles) {
      const orgId = `org-${crypto.randomUUID().slice(0, 8)}`;
      const parentOrgId = role.parentRoleKey ? roleKeyToOrgId.get(role.parentRoleKey) || null : null;
      roleKeyToOrgId.set(role.key, orgId);

      const roleName = shouldReplaceEntity ? replaceEntityText(role.name, fromEntity, toEntity) : role.name;
      const roleDesc = shouldReplaceEntity
        ? replaceEntityText(role.description, fromEntity, toEntity)
        : role.description;

      db.prepare(
        `INSERT INTO organizations (id, tenant_id, parent_id, name, code, role_type, description, inherit_parent_policies)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        orgId,
        tenantId,
        parentOrgId,
        roleName,
        role.code,
        role.roleType,
        roleDesc,
        role.inheritParentPolicies ? 1 : 0
      );

      createdOrgs.push({
        id: orgId,
        tenantId,
        parentId: parentOrgId,
        name: roleName,
        code: role.code,
        roleType: role.roleType,
        description: roleDesc,
        inheritParentPolicies: role.inheritParentPolicies,
      });

      const lensId = `lens-${crypto.randomUUID().slice(0, 8)}`;
      const lensName = shouldReplaceEntity ? replaceEntityText(role.lens.name, fromEntity, toEntity) : role.lens.name;
      const lensDesc = shouldReplaceEntity
        ? replaceEntityText(role.lens.description, fromEntity, toEntity)
        : role.lens.description;
      const keywords = shouldReplaceEntity
        ? replaceEntityList(role.lens.keywords, fromEntity, toEntity, true)
        : role.lens.keywords;
      const entities = shouldReplaceEntity
        ? replaceEntityList(role.lens.entities, fromEntity, toEntity, true)
        : role.lens.entities;
      const redlineKeywords = shouldReplaceEntity
        ? replaceEntityList(role.lens.redlineKeywords, fromEntity, toEntity, false)
        : role.lens.redlineKeywords;
      const promptStandard = shouldReplaceEntity
        ? replaceEntityText(role.lens.promptStandard, fromEntity, toEntity)
        : role.lens.promptStandard;
      const perspectivePrompt = shouldReplaceEntity
        ? replaceEntityText(role.lens.perspectivePrompt, fromEntity, toEntity)
        : role.lens.perspectivePrompt;

      db.prepare(`
        INSERT INTO lenses (
          id, org_id, name, description, keywords_json, entities_json, redline_keywords_json,
          tier1_threshold, tier2_threshold, tier3_threshold, prompt_standard, perspective_prompt,
          alpha_global_heat, beta_relevance
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        lensId,
        orgId,
        lensName,
        lensDesc,
        JSON.stringify(keywords),
        JSON.stringify(entities),
        JSON.stringify(redlineKeywords),
        role.lens.tier1Threshold,
        role.lens.tier2Threshold,
        role.lens.tier3Threshold,
        promptStandard,
        perspectivePrompt,
        role.lens.alphaGlobalHeat,
        role.lens.betaRelevance
      );
      lensesCreated++;

      for (const src of role.sources) {
        const srcId = src.id && !db.prepare('SELECT id FROM sources WHERE id = ?').get(src.id) ? src.id : `src-${crypto.randomUUID().slice(0, 8)}`;
        const srcName = shouldReplaceEntity ? replaceEntityText(src.name, fromEntity, toEntity) : src.name;
        const srcUrl =
          shouldReplaceEntity && src.connectorType === 'social_bridge'
            ? replaceEntityUrl(src.url, fromEntity, toEntity)
            : src.url;
        const srcNotes = shouldReplaceEntity ? replaceEntityText(src.notes || '', fromEntity, toEntity) : src.notes || '';
        db.prepare(`
          INSERT INTO sources (
            id, tenant_id, org_id, name, url, url_canon, connector_type, category, topic, tags_json, language,
            review_required, tier, enabled, last_fetched_at, last_status, item_count, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'ready', 0, ?)
        `).run(
          srcId,
          tenantId,
          orgId,
          srcName,
          srcUrl,
          canonicalizeUrl(srcUrl),
          src.connectorType,
          src.category,
          src.topic || '',
          JSON.stringify(src.tags || []),
          src.language || '',
          src.reviewRequired ? 1 : 0,
          src.tier,
          src.enabled === false ? 0 : 1,
          srcNotes
        );
        sourcesCreated++;
      }

      const pushEnabledForRole =
        input.rolePushEnabled && role.key in input.rolePushEnabled ? Boolean(input.rolePushEnabled[role.key]) : true;

      for (const ph of role.pushPlaceholders) {
        const pushId = `push-${crypto.randomUUID().slice(0, 8)}`;
        const chNameBase = shouldReplaceEntity ? replaceEntityText(ph.name, fromEntity, toEntity) : ph.name;
        const perRoleCfg = input.roleWebhooks?.[role.key];
        const finalWebhookUrl =
          pushDeliveryMode === 'demo_single_group' && input.demoWebhookUrl?.trim()
            ? input.demoWebhookUrl.trim()
            : perRoleCfg?.webhookUrl?.trim() || ph.webhookUrl;
        const finalSecret =
          pushDeliveryMode === 'demo_single_group'
            ? input.demoSecret?.trim() || ''
            : perRoleCfg?.secret?.trim() || '';
        const titlePrefix = pushDeliveryMode === 'demo_single_group' ? roleName : '';

        db.prepare(`
          INSERT INTO push_channels (
            id, org_id, platform, name, webhook_url, secret, delivery_mode, title_prefix, enabled, push_daily, push_redline, last_pushed_at, last_push_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
        `).run(
          pushId,
          orgId,
          ph.platform,
          pushDeliveryMode === 'demo_single_group' ? `[同群演示] ${chNameBase}` : chNameBase,
          finalWebhookUrl,
          finalSecret,
          pushDeliveryMode,
          titlePrefix,
          pushEnabledForRole && ph.enabled !== false ? 1 : 0,
          ph.pushDaily === false ? 0 : 1,
          ph.pushRedline === false ? 0 : 1,
          finalWebhookUrl.includes('demo-replace') ? 'placeholder_ready' : 'configured_ready'
        );
        pushChannelsCreated++;
      }
    }

    // Shared / Inherited Sources
    const rootOrg = createdOrgs.find((o) => !o.parentId) || createdOrgs[0];
    for (const s of preset.sharedSources) {
      if (s.scope === 'global') {
        const urlCanon = canonicalizeUrl(s.url);
        const existsGlobal = db
          .prepare("SELECT id FROM sources WHERE tenant_id = '__global__' AND (url_canon = ? OR url = ? OR id = ?)")
          .get(urlCanon, s.url, s.id || '__none__');
        if (!existsGlobal) {
          const newId =
            s.id && !db.prepare('SELECT id FROM sources WHERE id = ?').get(s.id)
              ? s.id
              : `src-${crypto.randomUUID().slice(0, 8)}`;
          db.prepare(`
            INSERT INTO sources (
              id, tenant_id, org_id, name, url, url_canon, connector_type, category, topic, tags_json, language,
              review_required, tier, enabled, last_fetched_at, last_status, item_count, notes
            ) VALUES (?, '__global__', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'ready', 0, ?)
          `).run(
            newId,
            s.name,
            s.url,
            urlCanon,
            s.connectorType,
            s.category,
            s.topic || '',
            JSON.stringify(s.tags || []),
            s.language || '',
            s.reviewRequired ? 1 : 0,
            s.tier,
            s.enabled === false ? 0 : 1,
            s.notes || ''
          );
          sourcesCreated++;
        }
      } else {
        const srcName = shouldReplaceEntity ? replaceEntityText(s.name, fromEntity, toEntity) : s.name;
        db.prepare(`
          INSERT INTO sources (
            id, tenant_id, org_id, name, url, url_canon, connector_type, category, topic, tags_json, language,
            review_required, tier, enabled, last_fetched_at, last_status, item_count, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'ready', 0, ?)
        `).run(
          `src-${crypto.randomUUID().slice(0, 8)}`,
          tenantId,
          rootOrg ? rootOrg.id : null,
          srcName,
          s.url,
          canonicalizeUrl(s.url),
          s.connectorType,
          s.category,
          s.topic || '',
          JSON.stringify(s.tags || []),
          s.language || '',
          s.reviewRequired ? 1 : 0,
          s.tier,
          s.enabled === false ? 0 : 1,
          s.notes || ''
        );
        sourcesCreated++;
      }
    }

    const tenant: Tenant = {
      id: tenantId,
      name: tenantName,
      type: preset.tenant.type,
      description: tenantDescription,
      deployMode,
      createdAt: now,
    };

    return {
      tenant,
      organizations: createdOrgs,
      lensesCreated,
      sourcesCreated,
      pushChannelsCreated,
      rootOrgId: rootOrg.id,
    };
  });

  if (preset.tenant.type !== 'personal') {
    setAppSetting('workspace_mode', { personalPureMode: false });
  }

  // Reuse existing shared fact base (last 7d / existing global events) without re-crawling — scoped ONLY to newly created orgs
  const existingEvents = listEventsWithArticles(txResult.tenant.id);
  const cutoff7d = Date.now() - 7 * 24 * 3600 * 1000;
  const recentSharedEvents = existingEvents.filter((ev) => {
    const t = Date.parse(ev.lastUpdatedAt || ev.firstSeenAt);
    return Number.isNaN(t) || t >= cutoff7d;
  });
  const eventsToEvaluate = recentSharedEvents.length > 0 ? recentSharedEvents : existingEvents;
  const newOrgIds = txResult.organizations.map((o) => o.id);

  let perspectivesGenerated = 0;
  for (const ev of eventsToEvaluate) {
    perspectivesGenerated += await generatePerspectivesForEvent(ev, newOrgIds);
  }

  return {
    ok: true,
    presetId: preset.id,
    ...txResult,
    entityApplied: shouldReplaceEntity ? toEntity : fromEntity || null,
    pushDeliveryMode,
    reusedFactEventsCount: eventsToEvaluate.length,
    perspectivesGenerated,
  };
}
