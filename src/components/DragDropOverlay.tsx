"use client";

import React from "react";
import { UploadCloud } from "lucide-react";

interface DragDropOverlayProps {
  isDragging?: boolean;
  onFilesDropped?: (files: File[]) => void;
  onDragLeave?: () => void;
}

export const DragDropOverlay: React.FC<DragDropOverlayProps> = ({
  isDragging = true,
  onFilesDropped,
  onDragLeave,
}) => {
  if (!isDragging) return null;

  return (
    <div
      onDragLeave={(e) => {
        e.preventDefault();
        onDragLeave?.();
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer?.files?.length && onFilesDropped) {
          onFilesDropped(Array.from(e.dataTransfer.files));
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-8 animate-in fade-in duration-200"
    >
      <div className="w-full h-full max-w-4xl max-h-[80vh] rounded-3xl border-2 border-dashed border-red-500 bg-red-500/10 flex flex-col items-center justify-center gap-4 text-center p-8 shadow-2xl shadow-red-500/20 pointer-events-none">
        <div className="p-6 rounded-3xl bg-red-500/20 text-red-500 ring-4 ring-red-500/20 animate-bounce">
          <UploadCloud className="w-16 h-16" />
        </div>
        <div className="space-y-2">
          <h2 className="text-2xl font-bold text-white tracking-tight">
            Drop files here to upload
          </h2>
          <p className="text-sm text-red-200 max-w-md">
            Files will be securely uploaded to your personal storage vault
          </p>
        </div>
      </div>
    </div>
  );
};
