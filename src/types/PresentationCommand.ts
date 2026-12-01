export type PresentationCommand =
  | { type: 'LOAD_SONG'; songId: number }
  | { type: 'CLEAR_SONG' }
  | { type: 'SHOW_SLIDE'; songId: number; sectionIndex: number; slideIndex: number }
  | { type: 'SHOW_CUSTOM_SLIDE'; songId: number; sectionTitle: string; lines: string[] }
  | { type: 'SET_LIVE'; live: boolean }

export interface PresentationCommandEnvelope {
  roomId: string
  senderDeviceId: string
  sequence: number
  command: PresentationCommand
}
