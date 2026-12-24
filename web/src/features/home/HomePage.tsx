// The landing page (`/`): what BlackBox is, its headline result and where to go next. Links from
// before the move (`/?…`, the latency experiment's view state) still open the experiment.

import { Link, Navigate, useLocation } from 'react-router-dom';

import { paths } from '../../shell/paths';
import { Workspace } from '../../shell/Workspace';

export default function HomePage() {
  const { search, hash } = useLocation();
  if (search) return <Navigate replace to={`${paths.explore()}${search}${hash}`} />;
  return (
    <Workspace>
      <div className="page">
        <h1>BlackBox HFT</h1>
        <p>
          <Link to={paths.explore()}>Open the latency experiment</Link>
        </p>
      </div>
    </Workspace>
  );
}
