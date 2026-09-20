import { useState, type KeyboardEvent } from 'react'
import { CloseIcon } from './icons'
import './tagInput.css'

interface TagInputProps {
  tags: string[]
  onChange: (tags: string[]) => void
  placeholder?: string
}

/** Chip-style free-form tag entry: type + Enter to add, click the x (or Backspace on an empty
 *  input) to remove. Shared between TaskForm (a task's own tags) and the saved-filter builder
 *  in TaskSidebar (the tag combination a filter matches). */
export function TagInput({ tags, onChange, placeholder = 'Add a tag' }: TagInputProps) {
  const [input, setInput] = useState('')

  const addTag = (): void => {
    const trimmed = input.trim()
    setInput('')
    if (!trimmed || tags.includes(trimmed)) return
    onChange([...tags, trimmed])
  }

  const removeTag = (tag: string): void => {
    onChange(tags.filter((t) => t !== tag))
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      addTag()
    } else if (e.key === 'Backspace' && input === '' && tags.length > 0) {
      removeTag(tags[tags.length - 1])
    }
  }

  return (
    <div className="tag-input">
      {tags.map((tag) => (
        <span key={tag} className="tag-chip">
          {tag}
          <button type="button" onClick={() => removeTag(tag)} aria-label={`Remove tag ${tag}`}>
            <CloseIcon />
          </button>
        </span>
      ))}
      <input
        type="text"
        className="tag-input-field"
        value={input}
        placeholder={tags.length === 0 ? placeholder : ''}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={addTag}
      />
    </div>
  )
}
