import React, { useEffect, useState } from 'react';
import {
  X,
  Sparkles,
  Check,
  Building2,
  User,
  Upload,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  Bell,
  Cpu,
  AlertCircle,
} from 'lucide-react';
import { api } from '../api';
import type { LlmStatus, PresetTemplate, PushDeliveryMode } from '../types';

interface PresetWizardModalProps {
  open: boolean;
  llm: LlmStatus;
  onClose: () => void;
  onApplied: (result: { tenantId: string; rootOrgId: string; summary: string }) => Promise<void>;
}

export const PresetWizardModal: React.FC<PresetWizardModalProps> = ({ open, llm, onClose, onApplied }) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [presets, setPresets] = useState<PresetTemplate[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 2 states
  const [tenantName, setTenantName] = useState('');
  const [tenantSlug, setTenantSlug] = useState('');
  const [deployMode, setDeployMode] = useState<'saas' | 'private'>('private');
  const [entityReplacement, setEntityReplacement] = useState('');
  const [selectedRoleKeys, setSelectedRoleKeys] = useState<string[]>([]);
  const [rolePushEnabled, setRolePushEnabled] = useState<Record<string, boolean>>({});

  // Step 3 states
  const [pushDeliveryMode, setPushDeliveryMode] = useState<PushDeliveryMode>('demo_single_group');
  const [demoWebhookUrl, setDemoWebhookUrl] = useState('');
  const [demoSecret, setDemoSecret] = useState('');
  const [roleWebhooks, setRoleWebhooks] = useState<Record<string, { webhookUrl: string; secret: string }>>({});

  // Custom JSON import
  const [showImport, setShowImport] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');
  const [importStatus, setImportStatus] = useState<string | null>(null);

  async function loadPresets(preferId?: string) {
    setLoading(true);
    try {
      const res = await api.getPresets();
      setPresets(res.presets);
      const nextId =
        preferId ||
        (res.presets.some((p) => p.id === 'enterprise_retail_jewelry_ctf_v1')
          ? 'enterprise_retail_jewelry_ctf_v1'
          : res.presets[0]?.id || '');
      if (nextId) {
        selectPreset(nextId, res.presets);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载模板失败');
    } finally {
      setLoading(false);
    }
  }

  function selectPreset(id: string, list = presets) {
    const p = list.find((x) => x.id === id);
    setSelectedPresetId(id);
    if (!p) return;
    setTenantName(p.tenant.defaultName);
    setTenantSlug(p.tenant.defaultSlug);
    setDeployMode(p.tenant.deployMode);
    setEntityReplacement(p.tenant.primaryEntity || '');
    const initialRoles = p.roles.filter((r) => r.required || r.defaultSelected !== false).map((r) => r.key);
    setSelectedRoleKeys(initialRoles);
    const pushMap: Record<string, boolean> = {};
    const hookMap: Record<string, { webhookUrl: string; secret: string }> = {};
    for (const r of p.roles) {
      pushMap[r.key] = true;
      hookMap[r.key] = { webhookUrl: '', secret: '' };
    }
    setRolePushEnabled(pushMap);
    setRoleWebhooks(hookMap);
    setPushDeliveryMode(p.roles.length > 1 ? 'demo_single_group' : 'prod_multi_group');
  }

  useEffect(() => {
    if (open) {
      setStep(1);
      setError(null);
      setShowImport(false);
      setImportStatus(null);
      loadPresets();
    }
  }, [open]);

  if (!open) return null;

  const activePreset = presets.find((p) => p.id === selectedPresetId) || null;

  function handleEntityChange(val: string) {
    const prevEntity = entityReplacement || activePreset?.tenant.primaryEntity || '';
    setEntityReplacement(val);
    if (activePreset?.tenant.primaryEntity && val.trim()) {
      const baseName = activePreset.tenant.defaultName;
      if (!tenantName || tenantName === baseName || (prevEntity && tenantName.includes(prevEntity))) {
        setTenantName(baseName.split(activePreset.tenant.primaryEntity).join(val.trim()));
      }
    }
  }

  function toggleRole(key: string, required?: boolean) {
    if (required) return;
    setSelectedRoleKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  async function handleImportCustom() {
    setImportStatus(null);
    setError(null);
    try {
      const parsed = JSON.parse(importJsonText);
      const res = await api.importPreset(parsed);
      if (res.ok && res.preset) {
        setImportStatus(`已成功校验并导入模板：${res.preset.name} (${res.preset.id})`);
        setShowImport(false);
        setImportJsonText('');
        await loadPresets(res.preset.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'JSON 解析或校验失败');
    }
  }

  async function handleApply() {
    if (!activePreset) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.applyPreset({
        presetId: activePreset.id,
        tenantName: tenantName.trim() || activePreset.tenant.defaultName,
        tenantSlug: tenantSlug.trim() || activePreset.tenant.defaultSlug,
        deployMode,
        selectedRoleKeys,
        entityReplacement: entityReplacement.trim() || undefined,
        rolePushEnabled,
        pushDeliveryMode,
        demoWebhookUrl: demoWebhookUrl.trim() || undefined,
        demoSecret: demoSecret.trim() || undefined,
        roleWebhooks: pushDeliveryMode === 'prod_multi_group' ? roleWebhooks : undefined,
      });

      await onApplied({
        tenantId: res.tenant.id,
        rootOrgId: res.rootOrgId,
        summary: `已一键装配「${res.tenant.name}」：创建 ${res.organizations.length} 个角色、${res.lensesCreated} 套滤镜、${res.sourcesCreated} 个信源、${res.pushChannelsCreated} 个飞书推送通道，并免重爬复用 ${res.reusedFactEventsCount} 条共享事实事件生成 ${res.perspectivesGenerated} 条角色解读。`,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">新建场景 / B 端多角色 3 步快速配置向导</h3>
              <p className="text-[11px] text-slate-400">
                1 分钟事务化生成租户、多角色滤镜、继承信源与飞书投递通道，并直接复用共享事实底座
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="px-6 py-3 bg-slate-950/60 border-b border-slate-800 flex items-center gap-3 text-xs">
          {[
            { n: 1 as const, label: 'Step 1 · 选行业模板' },
            { n: 2 as const, label: 'Step 2 · 勾角色与核心实体词' },
            { n: 3 as const, label: 'Step 3 · 模型与飞书投递' },
          ].map((s, idx) => (
            <React.Fragment key={s.n}>
              <button
                type="button"
                onClick={() => activePreset && setStep(s.n)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium transition-all cursor-pointer ${
                  step === s.n
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : step > s.n
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'text-slate-400 bg-slate-900 border border-slate-800'
                }`}
              >
                {step > s.n ? <Check className="w-3 h-3" /> : <span>{s.n}</span>}
                <span>{s.label}</span>
              </button>
              {idx < 2 && <div className="h-px flex-1 bg-slate-800" />}
            </React.Fragment>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span className="break-all">{error}</span>
            </div>
          )}
          {importStatus && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200">
              {importStatus}
            </div>
          )}

          {/* STEP 1 */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-slate-200">选择预置行业模板（或导入自定义 JSON 模板）</div>
                <button
                  type="button"
                  onClick={() => setShowImport((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 cursor-pointer"
                >
                  <Upload className="w-3 h-3" /> {showImport ? '收起 JSON 导入' : '导入自定义 JSON 模板'}
                </button>
              </div>

              {showImport && (
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-700 space-y-2.5">
                  <div className="text-[11px] text-slate-400">
                    粘贴符合 <code className="text-amber-300">presets/schema.json</code> 规范的 JSON 模板，校验通过后永久入库：
                  </div>
                  <textarea
                    rows={6}
                    value={importJsonText}
                    onChange={(e) => setImportJsonText(e.target.value)}
                    placeholder='{"id": "custom_retail_v1", "name": "...", "version": "1.0.0", ...}'
                    className="w-full p-2.5 rounded-lg bg-slate-900 border border-slate-700 text-[11px] font-mono text-slate-200"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleImportCustom}
                      disabled={!importJsonText.trim()}
                      className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 cursor-pointer"
                    >
                      校验并导入模板
                    </button>
                  </div>
                </div>
              )}

              {loading ? (
                <div className="text-xs text-slate-400 py-8 text-center">正在加载行业模板...</div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {presets.map((p) => {
                    const active = p.id === selectedPresetId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => selectPreset(p.id)}
                        className={`text-left p-4 rounded-xl border transition-all cursor-pointer space-y-2 ${
                          active
                            ? 'bg-amber-500/10 border-amber-500/60 ring-1 ring-amber-500/30'
                            : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {p.tenant.type === 'personal' ? (
                              <User className="w-4 h-4 text-sky-400 shrink-0" />
                            ) : (
                              <Building2 className="w-4 h-4 text-amber-400 shrink-0" />
                            )}
                            <span className="text-xs font-bold text-white">{p.name}</span>
                          </div>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0">
                            {p.builtIn ? '内置' : '自定义'}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 leading-relaxed">{p.description}</p>
                        <div className="flex items-center gap-2 flex-wrap pt-1 text-[10px]">
                          <span className="px-2 py-0.5 rounded bg-slate-900 text-amber-300 border border-slate-800">
                            {p.industry}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-800">
                            {p.roles.length} 个角色
                          </span>
                          <span className="px-2 py-0.5 rounded bg-slate-900 text-sky-300 border border-slate-800">
                            {p.sharedSources.length} 个共享信源
                          </span>
                          <span className="font-mono text-slate-500">{p.id}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* STEP 2 */}
          {step === 2 && activePreset && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-xl bg-slate-950/80 border border-slate-800">
                <div>
                  <label className="block text-[11px] text-amber-300 font-semibold mb-1">
                    核心实体词（5 秒品牌替换）
                  </label>
                  <input
                    value={entityReplacement}
                    onChange={(e) => handleEntityChange(e.target.value)}
                    placeholder={activePreset.tenant.primaryEntity || '例如：老凤祥 / 周大福'}
                    className="w-full px-3 py-2 bg-slate-900 border border-amber-500/50 rounded-lg text-xs text-white focus:outline-none focus:border-amber-400"
                  />
                  <div className="text-[10px] text-slate-500 mt-1">
                    修改后自动替换各角色 Prompt、关键词与实体词
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">租户/企业名称</label>
                  <input
                    value={tenantName}
                    onChange={(e) => setTenantName(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">部署形态</label>
                  <select
                    value={deployMode}
                    onChange={(e) => setDeployMode(e.target.value as 'saas' | 'private')}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-xs text-white"
                  >
                    <option value="private">独立私有化部署</option>
                    <option value="saas">多租户 SaaS</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-200">
                  勾选需要启用的角色（{selectedRoleKeys.length}/{activePreset.roles.length}）及单角色推送开关
                </div>
                {activePreset.roles.map((r) => {
                  const checked = selectedRoleKeys.includes(r.key);
                  const pushOn = rolePushEnabled[r.key] !== false;
                  return (
                    <div
                      key={r.key}
                      className={`p-3.5 rounded-xl border transition-all ${
                        checked ? 'bg-slate-950 border-amber-500/40' : 'bg-slate-950/40 border-slate-800/70 opacity-65'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <label className="flex items-start gap-2.5 cursor-pointer flex-1">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={r.required}
                            onChange={() => toggleRole(r.key, r.required)}
                            className="mt-1 accent-amber-500"
                          />
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-bold text-white">{r.name}</span>
                              {r.required ? (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                                  必选角色
                                </span>
                              ) : (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                                  可选角色
                                </span>
                              )}
                              {r.inheritParentPolicies && (
                                <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-400">
                                  <ShieldCheck className="w-3 h-3" /> 继承集团红线
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-400">{r.description}</p>
                            <div className="text-[10px] text-slate-500">
                              专属信源 {r.sources.length} 个 · 关注词 {r.lens.keywords.slice(0, 5).join(' / ')}
                            </div>
                          </div>
                        </label>

                        {checked && (
                          <button
                            type="button"
                            onClick={() =>
                              setRolePushEnabled((prev) => ({ ...prev, [r.key]: !pushOn }))
                            }
                            className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] border cursor-pointer ${
                              pushOn
                                ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                : 'bg-slate-900 text-slate-500 border-slate-800'
                            }`}
                          >
                            <Bell className="w-3 h-3" />
                            {pushOn ? '开启飞书推送' : '关闭推送'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 3 */}
          {step === 3 && activePreset && (
            <div className="space-y-4">
              {/* Global LLM Reuse */}
              <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Cpu className="w-4 h-4 text-emerald-400 shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-white">大模型配置：默认复用全局模型网关</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {llm.configured
                        ? `已启用 ${llm.strongModel} (${llm.maskedKey}) · 新建角色直接复用共享事实底座免重爬`
                        : '当前为零 Key 启发式引擎（可直接演示），后续在「设置 / Agent与私有化」填入 Key 即可全局生效'}
                    </div>
                  </div>
                </div>
                <span className="text-[10px] px-2 py-1 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                  自动复用
                </span>
              </div>

              {/* Delivery Mode Switch */}
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-slate-200">飞书投递模式选择</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setPushDeliveryMode('demo_single_group')}
                    className={`text-left p-3.5 rounded-xl border cursor-pointer ${
                      pushDeliveryMode === 'demo_single_group'
                        ? 'bg-amber-500/10 border-amber-500/60 text-white'
                        : 'bg-slate-950/60 border-slate-800 text-slate-300'
                    }`}
                  >
                    <div className="text-xs font-bold">演示单群模式（一鱼多吃同屏对比）</div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      仅填 1 个飞书群 Webhook（+ 可选 Secret），所有已启用角色推入同一演示群，卡片标题自动带 <code className="text-amber-300">[角色名]</code> 前缀。
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPushDeliveryMode('prod_multi_group')}
                    className={`text-left p-3.5 rounded-xl border cursor-pointer ${
                      pushDeliveryMode === 'prod_multi_group'
                        ? 'bg-amber-500/10 border-amber-500/60 text-white'
                        : 'bg-slate-950/60 border-slate-800 text-slate-300'
                    }`}
                  >
                    <div className="text-xs font-bold">生产分群模式（各部门独立群投递）</div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      按角色分别绑定独立飞书群 Webhook 与加签 Secret，留空将生成安全占位符，可随时在推送中心补充。
                    </p>
                  </button>
                </div>
              </div>

              {pushDeliveryMode === 'demo_single_group' ? (
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      演示群飞书 Webhook URL（留空则创建占位地址，可先 Dry-Run 校验）
                    </label>
                    <input
                      value={demoWebhookUrl}
                      onChange={(e) => setDemoWebhookUrl(e.target.value)}
                      placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      可选：飞书签名密钥 Secret（保存后严格脱敏，按官方 HMAC-SHA256 加签）
                    </label>
                    <input
                      type="password"
                      value={demoSecret}
                      onChange={(e) => setDemoSecret(e.target.value)}
                      placeholder="未开启签名校验可留空"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-white"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {activePreset.roles
                    .filter((r) => selectedRoleKeys.includes(r.key))
                    .map((r) => (
                      <div key={r.key} className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                        <div className="text-xs font-semibold text-white">{r.name}</div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          <input
                            value={roleWebhooks[r.key]?.webhookUrl || ''}
                            onChange={(e) =>
                              setRoleWebhooks((prev) => ({
                                ...prev,
                                [r.key]: { webhookUrl: e.target.value, secret: prev[r.key]?.secret || '' },
                              }))
                            }
                            placeholder="飞书 Webhook URL（留空生成占位）"
                            className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-[11px] font-mono text-white"
                          />
                          <input
                            type="password"
                            value={roleWebhooks[r.key]?.secret || ''}
                            onChange={(e) =>
                              setRoleWebhooks((prev) => ({
                                ...prev,
                                [r.key]: { webhookUrl: prev[r.key]?.webhookUrl || '', secret: e.target.value },
                              }))
                            }
                            placeholder="可选加签 Secret"
                            className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-[11px] font-mono text-white"
                          />
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-800 flex items-center justify-between bg-slate-950/60">
          <div>
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg text-xs text-slate-300 hover:text-white bg-slate-800 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> 上一步
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              取消
            </button>
            {step < 3 ? (
              <button
                type="button"
                disabled={!activePreset || (step === 2 && selectedRoleKeys.length === 0)}
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                className="inline-flex items-center gap-1 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 cursor-pointer"
              >
                下一步 <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={handleApply}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {submitting ? '正在装配并复用共享事实底座...' : '一键创建并切换到新租户'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
