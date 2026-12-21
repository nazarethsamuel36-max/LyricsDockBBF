import type { Presentation, Section, Slide, Line } from './PresentationTypes';

interface Stanza {
  title: string;
  lines: string[];
}

export type PresentationDensity = 4 | 2 | 1 | 'verse';

export const PROJECTOR_STAGE = {
  width: 1920,
  height: 1080,
  paddingX: 120,
  paddingY: 80,
  widthSafetyMargin: 24,
  fontSize: 80,
  lineHeight: 1.25,
  gap: 12,
  fontFamily: 'Helvetica, Arial, sans-serif',
  fontWeight: '600',
} as const;

let measureCtx: CanvasRenderingContext2D | null = null;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!measureCtx) {
    const canvas = document.createElement('canvas');
    measureCtx = canvas.getContext('2d');
  }
  if (measureCtx) {
    measureCtx.font = `${PROJECTOR_STAGE.fontWeight} ${PROJECTOR_STAGE.fontSize}px ${PROJECTOR_STAGE.fontFamily}`;
  }
  return measureCtx;
}

function countWrappedLines(text: string, maxWidth: number, ctx: CanvasRenderingContext2D | null): number {
  const trimmed = text.trim();
  if (!trimmed) return 1;

  if (!ctx) {
    // Fallback heuristic if Canvas is unavailable
    const approxCharsPerLine = Math.max(1, Math.floor(maxWidth / (PROJECTOR_STAGE.fontSize * 0.52)));
    return Math.max(1, Math.ceil(trimmed.length / approxCharsPerLine));
  }

  const words = trimmed.split(/\s+/);
  let lineCount = 1;
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && ctx.measureText(candidate).width > maxWidth) {
      lineCount += 1;
      current = word;
    } else {
      current = candidate;
    }
  }

  return lineCount;
}

function measureVerseHeight(lineVisualCounts: number[]): number {
  if (lineVisualCounts.length === 0) return 0;
  const linePx = PROJECTOR_STAGE.fontSize * PROJECTOR_STAGE.lineHeight;
  const totalVisualLines = lineVisualCounts.reduce((sum, n) => sum + n, 0);
  const totalGaps = Math.max(0, lineVisualCounts.length - 1) * PROJECTOR_STAGE.gap;
  return totalVisualLines * linePx + totalGaps;
}

function splitVerseToFitProjector(lines: string[]): string[][] {
  const maxWidth = PROJECTOR_STAGE.width - PROJECTOR_STAGE.paddingX * 2 - PROJECTOR_STAGE.widthSafetyMargin;
  const maxHeight = PROJECTOR_STAGE.height - PROJECTOR_STAGE.paddingY * 2;
  const ctx = getMeasureContext();
  const visualCounts = lines.map((line) => countWrappedLines(line, maxWidth, ctx));

  // If the entire verse fits on 1920x1080 at 80px, keep it as 1 slide
  if (measureVerseHeight(visualCounts) <= maxHeight || lines.length <= 1) {
    return [lines];
  }

  // Otherwise split only this verse into the minimum balanced number of slides
  const maxParts = lines.length;
  for (let parts = 2; parts <= maxParts; parts++) {
    const targetHeight = measureVerseHeight(visualCounts) / parts;
    const chunks: string[][] = [];
    let index = 0;

    for (let p = 0; p < parts && index < lines.length; p++) {
      const remainingParts = parts - p;
      const chunk: string[] = [];
      const chunkCounts: number[] = [];

      while (index < lines.length) {
        const remainingLines = lines.length - index;
        // Ensure at least 1 line remains for each remaining part
        if (chunk.length > 0 && remainingLines <= remainingParts - 1) break;

        const candidateCounts = [...chunkCounts, visualCounts[index]];
        const candidateHeight = measureVerseHeight(candidateCounts);

        if (chunk.length > 0 && candidateHeight > maxHeight) break;
        if (
          remainingParts > 1 &&
          chunk.length > 0 &&
          Math.abs(candidateHeight - targetHeight) > Math.abs(measureVerseHeight(chunkCounts) - targetHeight)
        ) {
          break;
        }

        chunk.push(lines[index]);
        chunkCounts.push(visualCounts[index]);
        index += 1;
      }

      chunks.push(chunk);
    }

    // Verify all lines fit across the generated chunks
    if (index === lines.length) {
      const allFit = chunks.every((chunk) => {
        const counts = chunk.map((line) => countWrappedLines(line, maxWidth, ctx));
        return measureVerseHeight(counts) <= maxHeight;
      });
      if (allFit) return chunks;
    }
  }

  // Safety fallback: 1 line per slide if a single verse cannot be grouped smaller
  return lines.map((line) => [line]);
}

export class PresentationRenderer {
  /**
   * Render a display string into a Presentation model
   * @param display - The raw display text from the song
   * @param density - Maximum lines per slide (4, 2, 1, or 'verse' for full stanza)
   */
  static render(display: string, density: PresentationDensity = 1): Presentation {
    const stanzas = this.parseStanzas(display);
    const sections = this.buildSections(stanzas, density);
    
    return {
      sections
    };
  }

  /**
   * Parse display text into stanzas
   * Stanzas are determined by section markers or blank lines
   */
  private static parseStanzas(display: string): Stanza[] {
    const lines = display.split('\n');
    const stanzas: Stanza[] = [];
    
    let currentTitle = '';
    let currentLines: string[] = [];
    let inBlankLines = false;
    
    for (const line of lines) {
      const trimmed = line.trim();
      
      // Check if this is a section marker
      const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
      
      if (sectionMatch) {
        // Save current stanza if it has content
        if (currentLines.length > 0) {
          stanzas.push({
            title: currentTitle,
            lines: currentLines
          });
        }
        
        // Start new stanza
        currentTitle = sectionMatch[1];
        currentLines = [];
        inBlankLines = false;
      } else if (trimmed === '') {
        // Blank line - mark as separator but don't end stanza yet
        // We'll only end the stanza when we encounter the next non-empty line
        inBlankLines = true;
      } else {
        // Non-empty line
        if (inBlankLines && currentLines.length > 0) {
          // Blank line was a separator - save current stanza
          stanzas.push({
            title: currentTitle,
            lines: currentLines
          });
          
          // Start new stanza with same title
          currentLines = [];
        }
        
        currentLines.push(trimmed);
        inBlankLines = false;
      }
    }
    
    // Save final stanza if it has content
    if (currentLines.length > 0) {
      stanzas.push({
        title: currentTitle,
        lines: currentLines
      });
    }
    
    // Filter out empty stanzas (Rule 3, Rule 5, Rule 6)
    return stanzas.filter(stanza => stanza.lines.length > 0);
  }

  /**
   * Build sections from stanzas with slide generation
   * @param stanzas - Parsed stanzas from display text
   * @param density - Maximum lines per slide (4, 2, 1, or 'verse')
   */
  private static buildSections(stanzas: Stanza[], density: PresentationDensity): Section[] {
    const sections: Section[] = [];
    
    for (const stanza of stanzas) {
      const slides = this.generateSlides(stanza.lines, density);
      
      if (slides.length > 0) {
        sections.push({
          title: stanza.title,
          slides
        });
      }
    }
    
    return sections;
  }

  /**
   * Generate slides from stanza lines
   * @param lines - Lyric lines from a stanza
   * @param density - Maximum lines per slide (4, 2, 1, or 'verse')
   * 'verse' mode: entire stanza on one slide
   * 1-line mode: 1 line per slide
   * 4-line mode: balanced distribution
   * 2-line mode: simple chunking for maximum readability
   */
  private static generateSlides(lines: string[], density: PresentationDensity): Slide[] {
    if (lines.length === 0) return [];

    // Verse mode: full stanza on one slide; only splits if the verse exceeds 1920x1080 at 80px
    if (density === 'verse') {
      const chunks = splitVerseToFitProjector(lines);
      return chunks.map(chunk => ({
        lines: chunk.map(text => ({ text }))
      }));
    }
    
    // 1-line mode: 1 line per slide
    if (density === 1) {
      return lines.map(text => ({
        lines: [{ text }]
      }));
    }

    // 2-line mode: simple chunking for maximum readability
    if (density === 2) {
      const slides: Slide[] = [];
      for (let i = 0; i < lines.length; i += 2) {
        const chunk = lines.slice(i, i + 2);
        slides.push({
          lines: chunk.map(text => ({ text }))
        });
      }
      return slides;
    }
    
    // 4-line mode: balanced distribution
    if (lines.length <= 4) {
      return [{
        lines: lines.map(text => ({ text }))
      }];
    }
    
    // Calculate optimal slide count
    const slideCount = Math.ceil(lines.length / 4);
    
    // Calculate base lines per slide and remainder
    const baseLinesPerSlide = Math.floor(lines.length / slideCount);
    const remainder = lines.length % slideCount;
    
    // Distribute lines evenly
    const slides: Slide[] = [];
    let lineIndex = 0;
    
    for (let i = 0; i < slideCount; i++) {
      // First 'remainder' slides get one extra line
      const linesInThisSlide = baseLinesPerSlide + (i < remainder ? 1 : 0);
      
      const slideLines = lines.slice(lineIndex, lineIndex + linesInThisSlide);
      slides.push({
        lines: slideLines.map(text => ({ text }))
      });
      
      lineIndex += linesInThisSlide;
    }
    
    return slides;
  }
}
