const SUBTITLE = /\.(srt|vtt)$/i
const MEDIA = /\.(mp4|m4v|mov|mkv|webm|avi|ts|mts|m2ts|mpg|mpeg|wmv|flv|3gp|ogv|mp3|m4a|aac|wav|flac|ogg|oga|opus|wma)$/i

export const ACCEPT_MEDIA = 'video/*,audio/*,.mkv,.avi,.ts,.mts,.m2ts,.flv,.wmv'
export const ACCEPT_SUBTITLES = '.srt,.vtt'
export const ACCEPT_ANY = `${ACCEPT_MEDIA},${ACCEPT_SUBTITLES}`

/** Sorts dropped or chosen files into {media, subtitles, rejected}. */
export function sortFiles(files) {
  const found = { media: null, subtitles: null, rejected: [] }
  for (const file of files) {
    if (SUBTITLE.test(file.name)) found.subtitles ??= file
    else if (/^(video|audio)\//.test(file.type) || MEDIA.test(file.name)) found.media ??= file
    else found.rejected.push(file)
  }
  return found
}

export const baseName = (name) => name.replace(/\.[^.]+$/, '')

export function formatSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`
}

export const TARGET_LANGUAGES = [
  'Slovak', 'Czech', 'English', 'German', 'Polish', 'Hungarian', 'Ukrainian', 'French', 'Spanish', 'Italian',
  'Portuguese', 'Dutch', 'Romanian', 'Bulgarian', 'Croatian', 'Serbian', 'Slovenian', 'Danish', 'Swedish', 'Norwegian',
  'Finnish', 'Estonian', 'Latvian', 'Lithuanian', 'Greek', 'Russian', 'Turkish', 'Arabic', 'Hebrew', 'Hindi',
  'Chinese (Simplified)', 'Chinese (Traditional)', 'Japanese', 'Korean', 'Vietnamese', 'Thai', 'Indonesian',
]
