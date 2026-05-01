"use client";

import { useEffect, useRef } from "react";
import type { PyodideOutput } from "@/lib/usePyodide";

interface OutputPanelProps {
  outputs: PyodideOutput[];
  isRunning: boolean;
}

export default function OutputPanel({ outputs, isRunning }: OutputPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [outputs]);

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-b-lg border border-[#313244] bg-[#11111b]">
      <div
        ref={scrollRef}
        className="flex-1 overflow-auto p-4 font-mono text-sm leading-relaxed"
      >
        {outputs.length === 0 && !isRunning && (
          <p className="text-[#6c7086] italic">
            Output will appear here. Press Shift+Enter or click Run to execute.
          </p>
        )}

        {outputs.map((output, i) => {
          switch (output.type) {
            case "stdout":
              return (
                <pre key={i} className="whitespace-pre-wrap text-[#cdd6f4]">
                  {output.text}
                </pre>
              );
            case "stderr":
              return (
                <pre key={i} className="whitespace-pre-wrap text-[#fab387]">
                  {output.text}
                </pre>
              );
            case "result":
              return (
                <pre key={i} className="whitespace-pre-wrap text-[#a6e3a1]">
                  {output.text}
                </pre>
              );
            case "error":
              return (
                <div key={i} className="mb-2">
                  {output.traceback && (
                    <pre className="whitespace-pre-wrap text-[#585b70] text-xs mb-1">
                      {output.traceback}
                    </pre>
                  )}
                  <pre className="whitespace-pre-wrap text-[#f38ba8]">
                    {output.text}
                  </pre>
                </div>
              );
            case "chart":
              return (
                <div key={i} className="my-3">
                  <img
                    src={`data:image/png;base64,${output.imageData}`}
                    alt="Chart output"
                    className="max-w-full rounded-lg border border-[#313244]"
                  />
                </div>
              );
            default:
              return null;
          }
        })}

        {isRunning && (
          <div className="flex items-center gap-2 text-[#89b4fa]">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#89b4fa]" />
            Running...
          </div>
        )}
      </div>
    </div>
  );
}
