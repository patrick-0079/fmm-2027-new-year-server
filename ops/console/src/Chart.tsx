import { useEffect, useRef } from 'react'
import { init, use } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { TooltipComponent, LegendComponent, GridComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { Sample } from './model'
import { time } from './model'

use([LineChart, TooltipComponent, LegendComponent, GridComponent, CanvasRenderer])
const palette = ['#245de7', '#00a594', '#e48b1c', '#9852e4']
export default function Chart({
  rows,
  series,
  factor = 1,
  height = 224,
  unit = '',
}: {
  rows: Sample[]
  series: Record<string, string>
  factor?: number
  height?: number
  unit?: string
}) {
  const el = useRef<HTMLDivElement>(null)
  const chart = useRef<ReturnType<typeof init> | null>(null)
  const spec = JSON.stringify(series)
  useEffect(() => {
    const view = init(el.current!, undefined, {
      renderer: 'canvas',
      devicePixelRatio: Math.min(2, devicePixelRatio),
    })
    chart.current = view
    const observer = new ResizeObserver(() => view.resize())
    observer.observe(el.current!)
    return () => {
      observer.disconnect()
      view.dispose()
    }
  }, [])
  useEffect(() => {
    const full = (rows.at(-1)?.ts ?? 0) - (rows[0]?.ts ?? 0) > 24 * 3600_000
    const data: (Sample | { ts: number })[] = []
    for (const row of rows) {
      const last = data.at(-1)
      if (last && row.ts - last.ts > Math.max(2 * (row.ms || 0), 15000)) data.push({ ts: last.ts + 1 })
      data.push(row)
    }
    chart.current?.setOption(
      {
        animation: false,
        color: palette,
        textStyle: { fontFamily: 'Segoe UI, Microsoft YaHei UI, sans-serif', color: '#66748e' },
        tooltip: {
          trigger: 'axis',
          renderMode: 'richText',
          confine: true,
          valueFormatter: (x: number) => (x == null ? '—' : x + unit),
        },
        grid: { top: 42, bottom: 30, left: 48, right: 22 },
        legend: {
          top: 1,
          right: 0,
          icon: 'circle',
          itemWidth: 8,
          itemHeight: 8,
          textStyle: { color: '#52607b' },
        },
        xAxis: {
          type: 'time',
          axisLabel: {
            hideOverlap: true,
            formatter: (x: number) => time(x, full).slice(0, full ? -3 : undefined),
          },
          axisLine: { show: false },
          axisTick: { show: false },
          splitNumber: 4,
        },
        yAxis: {
          type: 'value',
          min: 0,
          splitNumber: 4,
          axisLabel: { formatter: (v: number) => (v >= 10000 ? Math.round(v / 1000) + 'k' : String(v)) },
          splitLine: { lineStyle: { color: '#e9edf5', type: 'dashed' } },
        },
        series: Object.entries(series).map(([key, name], i) => ({
          name,
          type: 'line',
          sampling: 'lttb',
          connectNulls: false,
          smooth: 0.12,
          showSymbol: rows.length < 3,
          lineStyle: { width: 2 },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: palette[i] + '34' },
                { offset: 1, color: palette[i] + '03' },
              ],
            },
          },
          data: data.map((v: Sample | { ts: number }) => {
            const x = (v as Sample)[key]
            return [v.ts, x == null ? null : +(x * factor).toFixed(2)]
          }),
        })),
      },
      true
    )
  }, [rows, spec, factor, unit])
  return (
    <div className="chart" style={{ height }}>
      <div ref={el} />
      {!rows.length && <small>等待首个样本</small>}
    </div>
  )
}
