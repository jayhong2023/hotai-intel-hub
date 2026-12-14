import React, { useState, useEffect } from 'react';
import { Sliders, Save, ShieldCheck, CheckCircle2 } from 'lucide-react';
import type { Lens, Organization } from '../types';
import { api } from '../api';

interface LensManagerProps {
  org: Organization;
  lens: Lens | null;
  inheritedRedlines: string[];
  parentOrgName: string | null;
  onSaved: () => Promise<void>;
}

export const LensManager: React.FC<LensManagerProps> = ({
  org,
  lens,
  inheritedRedlines,
  parentOrgName,
  onSaved,
}) => {
  const [form, setForm] = useState<Lens | null>(lens);
  const [kwText, setKwText] = useState('');
  const [entText, setEntText] = useState('');
  const [redText, setRedText] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  useEffect(() => {
    setForm(lens);
    if (lens) {
      setKwText(lens.keywords.join(', '));
      setEntText(lens.entities.join(', '));
      setRedText(lens.redlineKeywords.join(', '));
    }
    setSavedToast(false);
  }, [lens]);

  if (!form) {
    return <div className="text-xs text-slate-400 p-6">当前组织暂未配置情报滤镜。</div>;
  }

  function splitList(str: string): string[] {
    return str
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setSavedToast(false);
    try {
      await api.updateLens(org.id, {
        ...form,
        keywords: splitList(kwText),
        entities: splitList(entText),
        redlineKeywords: splitList(redText),
      });
      setSavedToast(true);
      await onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSave} className="max-w-4xl space-y-5">
      <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Sliders className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">情报滤镜配置 (Lens) — {org.name}</h2>
            <p className="text-xs text-slate-400">
              决定同一事实底座中的哪些事件进入本组织首页，以及 AI 用什么角色立场输出解读与行动建议
            </p>
          </div>
        </div>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 cursor-pointer"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? '保存并重算视角...' : '保存配置并重算热榜'}
        </button>
      </div>

      {savedToast && (
        <div className="px-4 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          滤镜已保存，后台已基于新标准重新计算本组织的事件相关度与角色研判！
        </div>
      )}

      {parentOrgName && inheritedRedlines.length > 0 && (
        <div className="p-4 rounded-xl bg-emerald-500/5 border border-emerald-500/25 space-y-2">
          <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4" /> 树状策略继承已开启（继承自：{parentOrgName}）
          </div>
          <p className="text-[11px] text-slate-400">
            以下集团级红线告警词由总部强制下发，本组织无法关闭，命中后将自动置顶并触发企微/飞书红线预警：
          </p>
          <div className="flex flex-wrap gap-1.5">
            {inheritedRedlines.map((r) => (
              <span key={r} className="text-[11px] px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                {r}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-900/70 border border-slate-800 rounded-xl p-5">
        <div className="md:col-span-2">
          <label className="block text-xs font-semibold text-slate-300 mb-1">滤镜名称</label>
          <input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1">关注主题关键词（逗号分隔）</label>
          <textarea
            rows={3}
            value={kwText}
            onChange={(e) => setKwText(e.target.value)}
            className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1">重点实体 / 品牌 / 竞品名单</label>
          <textarea
            rows={3}
            value={entText}
            onChange={(e) => setEntText(e.target.value)}
            className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
          />
        </div>

        <div className="md:col-span-2">
          <label className="block text-xs font-semibold text-rose-300 mb-1">本组织叠加红线预警词（命中即触发告警）</label>
          <input
            value={redText}
            onChange={(e) => setRedText(e.target.value)}
            className="w-full px-3 py-2 bg-slate-950 border border-rose-500/40 rounded-lg text-xs text-white"
          />
        </div>
      </div>

      {/* AIHOT Tiered Thresholds & Weights */}
      <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-5 space-y-4">
        <h3 className="text-xs font-bold text-white">AIHOT 分级入选门槛 & 双轨排序权重</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-[11px] text-emerald-300 mb-1">L1 官方一手门槛 ({form.tier1Threshold}分)</label>
            <input
              type="range"
              min={45}
              max={85}
              value={form.tier1Threshold}
              onChange={(e) => setForm({ ...form, tier1Threshold: Number(e.target.value) })}
              className="w-full accent-emerald-400"
            />
          </div>
          <div>
            <label className="block text-[11px] text-sky-300 mb-1">L2 垂直媒体门槛 ({form.tier2Threshold}分)</label>
            <input
              type="range"
              min={55}
              max={90}
              value={form.tier2Threshold}
              onChange={(e) => setForm({ ...form, tier2Threshold: Number(e.target.value) })}
              className="w-full accent-sky-400"
            />
          </div>
          <div>
            <label className="block text-[11px] text-purple-300 mb-1">L3 社媒自媒体门槛 ({form.tier3Threshold}分)</label>
            <input
              type="range"
              min={60}
              max={95}
              value={form.tier3Threshold}
              onChange={(e) => setForm({ ...form, tier3Threshold: Number(e.target.value) })}
              className="w-full accent-purple-400"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1">评审筛选标准 Prompt</label>
            <textarea
              rows={3}
              value={form.promptStandard}
              onChange={(e) => setForm({ ...form, promptStandard: e.target.value })}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-amber-300 mb-1">角色化解读 Prompt（决定“一鱼多吃”输出视角）</label>
            <textarea
              rows={3}
              value={form.perspectivePrompt}
              onChange={(e) => setForm({ ...form, perspectivePrompt: e.target.value })}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
            />
          </div>
        </div>
      </div>
    </form>
  );
};
