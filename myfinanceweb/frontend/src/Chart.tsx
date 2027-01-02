import { useEffect, useRef } from "react";

type ChartClick = (event: { dataIndex: number; seriesIndex: number; name: string; seriesName: string }) => void;

interface ChartInstance {
  setOption(option: object, replace: boolean): void;
  on(event: "click", listener: ChartClick): void;
  off(event: "click", listener: ChartClick): void;
  resize(): void;
  dispose(): void;
}

// The vendored ECharts script loads before the application entry point.
declare const echarts: { init(node: HTMLDivElement): ChartInstance };

type Props = { id: string; option: object; onClick?: ChartClick; className?: string };

export default function Chart({ id, option, onClick, className = "chart" }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<ChartInstance | null>(null);

  useEffect(() => {
    const node = host.current!;
    const chart = echarts.init(node);
    instance.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(node);
    return () => {
      observer.disconnect();
      chart.dispose();
      instance.current = null;
    };
  }, []);

  useEffect(() => {
    instance.current!.setOption(option, true);
  }, [option]);

  useEffect(() => {
    if (!onClick) return;
    const chart = instance.current!;
    chart.on("click", onClick);
    return () => chart.off("click", onClick);
  }, [onClick]);

  return <div ref={host} id={id} className={className} />;
}
