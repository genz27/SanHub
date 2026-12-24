'use client';

import { useState, useEffect } from 'react';
import { BarChart3, Users, Zap, Loader2 } from 'lucide-react';
import { CustomSelect } from '@/components/ui/select-custom';
import type { StatsOverview } from '@/types';
import { formatBalance } from '@/lib/utils';

const DAY_OPTIONS = [7, 30, 90].map((days) => ({ value: String(days), label: `最近 ${days} 天` }));

// Calculate nice Y-axis ticks
function calcYAxisTicks(max: number): number[] {
  if (max <= 0) return [0];
  const magnitude = Math.pow(10, Math.floor(Math.log10(max)));
  let step = magnitude;
  if (max / step < 3) step = magnitude / 2;
  if (max / step > 6) step = magnitude * 2;
  step = Math.max(1, Math.round(step));
  const ticks: number[] = [];
  for (let v = 0; v <= max; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

export default function StatsPage() {
  const [stats, setStats] = useState<StatsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(30);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    fetch(`/api/admin/stats?days=${days}`, { signal })
      .then(async response => response.ok ? (await response.json()).data : null)
      .then(data => { if (!signal.aborted) setStats(data); })
      .catch(() => { if (!signal.aborted) setStats(null); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [days, attempt]);

  if (loading && !stats) return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin" /></div>;
  if (!stats) return <button className="app-secondary" onClick={() => setAttempt(value => value + 1)}>统计加载失败，点击重试</button>;

  const maxGen = Math.max(...stats.dailyStats.map(d => d.generations), 1);
  const maxUsers = Math.max(...stats.dailyStats.map(d => d.users), 1);
  const genTicks = calcYAxisTicks(maxGen);
  const userTicks = calcYAxisTicks(maxUsers);
  const genCeil = genTicks[genTicks.length - 1] || 1;
  const userCeil = userTicks[userTicks.length - 1] || 1;
  const counts = { image: 0, video: 0 };
  for (const item of stats.generationTypes) {
    if (item.type.endsWith('-video')) counts.video += item.count;
    if (item.type.endsWith('-image')) counts.image += item.count;
  }
  const total = counts.image + counts.video;
  const typeItems = [
    { type: 'image', label: '图像', count: counts.image, color: 'from-white/50 to-white' },
    { type: 'video', label: '视频', count: counts.video, color: 'from-white/20 to-white/60' },
  ].filter(item => item.count).map(item => ({ ...item, percent: Math.round(item.count / total * 100) }));

  return (
    <div className="space-y-6" aria-busy={loading}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="app-heading"><h1>数据统计</h1><em>Analytics</em>{loading && <Loader2 className="h-4 w-4 animate-spin" />}</div>
        </div>
        <CustomSelect
          label="统计时间范围"
          value={String(days)}
          onValueChange={(value) => setDays(Number(value))}
          options={DAY_OPTIONS}
          className="min-h-[42px] w-full px-4 sm:w-36"
        />
      </div>

      {/* Overview Cards */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard icon={Users} label="总用户" value={stats.totalUsers} />
        <StatCard icon={Zap} label="总生成" value={stats.totalGenerations} />
        <StatCard icon={Users} label="今日新增用户" value={stats.todayUsers} />
        <StatCard icon={BarChart3} label="今日生成" value={stats.todayGenerations} />
      </div>

      {/* Generation Chart */}
      <div className="app-panel p-6 relative overflow-hidden">
        <div className="relative">
          <h2 className="text-lg font-semibold text-foreground mb-4">生成量趋势</h2>
        {stats.dailyStats.length === 0 ? (
          <div className="h-48 flex items-center justify-center text-foreground/40">暂无数据</div>
        ) : (
          <div className="flex">
            {/* Y-axis */}
            <div className="flex flex-col justify-between h-48 pr-2 text-right">
              {[...genTicks].reverse().map((v) => (
                <span key={v} className="text-[10px] text-foreground/40">{v}</span>
              ))}
            </div>
            {/* Chart */}
            <div className="min-w-0 flex-1 flex flex-col">
              <div className="h-48 flex items-end gap-px sm:gap-[2px] border-l border-b border-border/70 pl-1 relative">
                <div className="absolute inset-0 bg-[linear-gradient(to_top,rgba(148,163,184,0.2)_1px,transparent_1px)] bg-[length:100%_24px] pointer-events-none" />
                {stats.dailyStats.map((day, i) => (
                  <div key={day.date || i} className="flex-1 h-full flex items-end justify-center group relative min-w-0">
                    <div 
                      className="w-full max-w-[20px] bg-gradient-to-t from-white/25 to-white rounded-t opacity-80 group-hover:opacity-100 transition-opacity"
                      style={{ height: `${(day.generations / genCeil) * 100}%`, minHeight: day.generations > 0 ? '4px' : '0' }}
                      title={`${day.date}: ${day.generations}`}
                    />
                  </div>
                ))}
              </div>
              {/* X-axis */}
              <div className="flex justify-between mt-2 pl-1">
                {stats.dailyStats.filter((_, i) => i % Math.ceil(stats.dailyStats.length / 7) === 0).map((day) => (
                  <span key={day.date} className="text-[10px] text-foreground/40">{day.date?.slice(5)}</span>
                ))}
              </div>
            </div>
          </div>
        )}
        </div>
      </div>

      {/* User Growth Chart */}
      <div className="app-panel p-6 relative overflow-hidden">
        <div className="relative">
          <h2 className="text-lg font-semibold text-foreground mb-4">用户增长</h2>
        {stats.dailyStats.length === 0 ? (
          <div className="h-48 flex items-center justify-center text-foreground/40">暂无数据</div>
        ) : (
          <div className="flex">
            {/* Y-axis */}
            <div className="flex flex-col justify-between h-48 pr-2 text-right">
              {[...userTicks].reverse().map((v) => (
                <span key={v} className="text-[10px] text-foreground/40">{v}</span>
              ))}
            </div>
            {/* Chart */}
            <div className="min-w-0 flex-1 flex flex-col">
              <div className="h-48 flex items-end gap-px sm:gap-[2px] border-l border-b border-border/70 pl-1 relative">
                <div className="absolute inset-0 bg-[linear-gradient(to_top,rgba(148,163,184,0.2)_1px,transparent_1px)] bg-[length:100%_24px] pointer-events-none" />
                {stats.dailyStats.map((day, i) => (
                  <div key={day.date || i} className="flex-1 h-full flex items-end justify-center group relative min-w-0">
                    <div 
                      className="w-full max-w-[20px] bg-gradient-to-t from-white/15 to-white/65 rounded-t opacity-80 group-hover:opacity-100 transition-opacity"
                      style={{ height: `${(day.users / userCeil) * 100}%`, minHeight: day.users > 0 ? '4px' : '0' }}
                      title={`${day.date}: ${day.users}`}
                    />
                  </div>
                ))}
              </div>
              {/* X-axis */}
              <div className="flex justify-between mt-2 pl-1">
                {stats.dailyStats.filter((_, i) => i % Math.ceil(stats.dailyStats.length / 7) === 0).map((day) => (
                  <span key={day.date} className="text-[10px] text-foreground/40">{day.date?.slice(5)}</span>
                ))}
              </div>
            </div>
          </div>
        )}
        </div>
      </div>

      {/* Generation Type Distribution */}
      <div className="app-panel p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-foreground">生成类型分布</h2>
          <span className="text-xs text-foreground/40">最近 {days} 天</span>
        </div>
        {typeItems.length === 0 ? (
          <div className="h-40 flex items-center justify-center text-foreground/40">暂无数据</div>
        ) : (
          <div className="space-y-3">
            {typeItems.map((item) => (
              <div key={item.type} className="flex items-center gap-3">
                <div className="w-14 text-xs text-foreground/60">{item.label}</div>
                <div className="flex-1 h-2.5 rounded-full bg-card/70 border border-border/70 overflow-hidden">
                  <div
                    className={`h-full bg-gradient-to-r ${item.color}`}
                    style={{ width: `${item.percent}%` }}
                  />
                </div>
                <div className="w-12 text-right text-xs text-foreground/60">{item.count}</div>
                <div className="w-10 text-right text-xs text-foreground/40">{item.percent}%</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Daily Details Table */}
      <div className="app-panel overflow-hidden">
        <div className="p-5 border-b border-border/70">
          <h2 className="text-lg font-semibold text-foreground">每日明细</h2>
        </div>
        <div className="overflow-x-auto no-scrollbar max-h-96">
          <table className="w-full min-w-[640px]">
            <thead className="sticky top-0 bg-background/60 backdrop-blur">
              <tr className="border-b border-border/70">
                <th className="text-left text-sm font-medium text-foreground/50 px-5 py-3">日期</th>
                <th className="text-right text-sm font-medium text-foreground/50 px-5 py-3">新用户</th>
                <th className="text-right text-sm font-medium text-foreground/50 px-5 py-3">生成次数</th>
                <th className="text-right text-sm font-medium text-foreground/50 px-5 py-3">消耗积分</th>
              </tr>
            </thead>
            <tbody>
              {[...stats.dailyStats].reverse().map((day) => (
                <tr key={day.date} className="border-b border-border/70 hover:bg-card/60">
                  <td className="px-5 py-3 text-foreground">{day.date}</td>
                  <td className="px-5 py-3 text-right text-foreground/80">{day.users}</td>
                  <td className="px-5 py-3 text-right text-foreground/80">{day.generations}</td>
                  <td className="px-5 py-3 text-right text-foreground/80">{formatBalance(day.points)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function StatCard({ icon: Icon, label, value }: { icon: typeof Users; label: string; value: number }) {
  return (
    <div className="app-panel p-4 sm:p-5">
      <div className="flex items-center justify-between gap-1 text-sm text-muted-foreground">
        {label}<Icon size={16} />
      </div>
      <p className="mt-3 break-all text-2xl font-medium tabular-nums">{value.toLocaleString()}</p>
    </div>
  );
}
