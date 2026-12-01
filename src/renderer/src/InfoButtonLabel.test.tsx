import { InfoButtonLabel } from './InfoButtonLabel';
import { render } from '@testing-library/react';

it('shows the info button only when there is a description', () => {
  const { container, rerender } = render(
    <InfoButtonLabel description="What it means" name="Food" show />,
  );
  expect(container.querySelector('i.icon')).toBeInTheDocument();

  rerender(<InfoButtonLabel name="Food" show />);
  expect(container.querySelector('i.icon')).not.toBeInTheDocument();
});
