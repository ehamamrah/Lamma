import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PasswordSetting } from './PasswordSetting';

describe('PasswordSetting', () => {
  it('sets a password and clears the field afterwards', async () => {
    const update = vi.fn().mockResolvedValue(true);
    render(<PasswordSetting requiresPassword={false} update={update} />);
    await userEvent.click(screen.getByRole('button', { name: /set password/i }));
    await userEvent.type(screen.getByLabelText(/new meeting password/i), 'correct-horse');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(update).toHaveBeenCalledWith({ password: 'correct-horse' });
    expect(screen.queryByLabelText(/new meeting password/i)).not.toBeInTheDocument();
  });

  it('removes the password with null after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const update = vi.fn().mockResolvedValue(true);
    render(<PasswordSetting requiresPassword update={update} />);
    await userEvent.click(screen.getByRole('button', { name: /remove password/i }));
    expect(update).toHaveBeenCalledWith({ password: null });
  });

  it('warns the host while the meeting is under attack', () => {
    render(<PasswordSetting requiresPassword underAttack update={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/wrong passwords/i);
  });

  it('keeps the form open when the server rejects the change', async () => {
    const update = vi.fn().mockResolvedValue(false);
    render(<PasswordSetting requiresPassword update={update} />);
    await userEvent.click(screen.getByRole('button', { name: /change/i }));
    await userEvent.type(screen.getByLabelText(/new meeting password/i), 'another-secret');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(screen.getByLabelText(/new meeting password/i)).toHaveValue('another-secret');
  });
});
