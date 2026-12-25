import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import StartScreen from '../components/StartScreen.jsx'
import { listProjects, saveProject } from '../lib/store.js'

it('deletes a project only after asking', async () => {
  const cue = { id: 'a', start: 0, end: 1, text: 'x' }
  await saveProject({ id: 'one', name: 'Holiday', file: null, duration: 0, cues: [cue, { ...cue, id: 'b' }] })
  render(<StartScreen onError={() => {}} onCreate={() => {}} onOpen={() => {}} />)
  await userEvent.click(await screen.findByLabelText('Delete Holiday'))
  expect(screen.getByRole('dialog').textContent).toContain('2 subtitles')
  await userEvent.click(screen.getByText('Cancel'))
  expect(await listProjects()).toHaveLength(1)
  await userEvent.click(screen.getByLabelText('Delete Holiday'))
  await userEvent.click(document.querySelector('[data-primary]'))
  await waitFor(() => expect(screen.queryByText('Holiday')).toBeNull())
  expect(await listProjects()).toHaveLength(0)
})
